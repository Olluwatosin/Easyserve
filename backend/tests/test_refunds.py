"""Giving money back, and marking a whole order served.

Staff were told to refund a paid order and had nowhere to do it, so the night's
takings went on counting money that had left the building. The owner's "Mark
Fully Served" button called an address that did not exist.
"""
import os
import uuid

import pytest
import pytest_asyncio

pytestmark = pytest.mark.asyncio(loop_scope="module")

DB_URL = os.environ.get("DATABASE_URL", "")


async def _db_available() -> bool:
    if not DB_URL:
        return False
    try:
        from sqlalchemy import text
        from app.database import engine
        async with engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
        return True
    except Exception:
        return False


@pytest_asyncio.fixture(scope="module", loop_scope="module", autouse=True)
async def _schema():
    if not await _db_available():
        pytest.skip("no database available")
    from app.database import Base, engine
    import app.models  # noqa: F401
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    yield
    await engine.dispose()


@pytest_asyncio.fixture(loop_scope="module")
async def client():
    import httpx
    from httpx import ASGITransport
    from app.main import app
    async with httpx.AsyncClient(
        transport=ASGITransport(app=app), base_url="http://t"
    ) as c:
        yield c


def _uniq() -> str:
    return uuid.uuid4().hex[:10]


async def _venue(client):
    r = await client.post(
        "/api/v1/auth/register",
        json={
            "venue_name": f"Checks {_uniq()}",
            "full_name": "Owner",
            "email": f"owner-{_uniq()}@test.com",
            "password": "OwnerPass123!",
        },
    )
    owner = {"Authorization": f"Bearer {r.json()['access_token']}"}
    table = (
        await client.post("/api/v1/tables", json={"label": "VIP 1"}, headers=owner)
    ).json()
    cat = (
        await client.post(
            "/api/v1/menu/categories", json={"name": "Drinks"}, headers=owner
        )
    ).json()
    items = []
    for name in ("Test Gin", "Test Lager"):
        r = await client.post(
            "/api/v1/menu/items",
            json={
                "category_id": cat["id"],
                "name": name,
                "price": 5000,
                "item_type": "drink",
            },
            headers=owner,
        )
        items.append(r.json())
    return owner, table, *items


async def _order(client, owner, table, lines, by="guest", **extra):
    """The same round, sent the way a guest or a member of staff sends it."""
    body = {"items": [{"menu_item_id": i["id"], "quantity": q} for i, q in lines], **extra}
    if by == "guest":
        return await client.post(f"/api/v1/customer/orders/{table['qr_token']}", json=body)
    return await client.post(
        "/api/v1/orders", json={**body, "table_id": table["id"]}, headers=owner
    )


async def _orders(client, owner):
    return (await client.get("/api/v1/orders", headers=owner)).json()


async def _take_off_sale(client, owner, item):
    r = await client.patch(f"/api/v1/menu/items/{item['id']}/availability", headers=owner)
    assert r.json()["is_available"] is False



async def _paid(client, lines=2):
    """A paid ₦5,000-a-line order with one line served and the rest not."""
    owner, table, gin, lager = await _venue(client)
    order = (
        await _order(client, owner, table, [(gin, 1), (lager, 1)][:lines])
    ).json()
    items = {i["name"]: i for i in order["items"]}
    await client.patch(
        f"/api/v1/orders/items/{items['Test Gin']['id']}/status",
        json={"status": "delivered"},
        headers=owner,
    )
    r = await client.post(
        "/api/v1/payments/cash",
        json={"order_id": order["id"], "amount": order["grand_total"], "cash_confirmed": True},
        headers=owner,
    )
    assert r.status_code == 201, r.text
    return owner, order, items


async def _refund(client, headers, order, amount, **extra):
    return await client.post(
        "/api/v1/payments/refunds",
        json={
            "id": str(uuid.uuid4()),
            "order_id": order["id"],
            "amount": amount,
            "method": "cash",
            "reason": "Ran out",
            **extra,
        },
        headers=headers,
    )


async def _revenue(client, owner):
    tonight = (await client.get("/api/v1/analytics/tonight", headers=owner)).json()
    summary = (await client.get("/api/v1/analytics/summary", headers=owner)).json()
    assert tonight["today_revenue"] == summary["today_revenue"]
    return tonight["today_revenue"]


async def test_a_refund_comes_off_the_night(client):
    owner, order, _ = await _paid(client)
    assert await _revenue(client, owner) == 10000

    r = await _refund(client, owner, order, 4000)
    assert r.status_code == 201, r.text

    assert await _revenue(client, owner) == 6000
    (after,) = await _orders(client, owner)
    assert (after["status"], after["grand_total"], after["amount_refunded"]) == ("paid", 10000, 4000)
    report = (await client.get("/api/v1/analytics/shift-report", headers=owner)).json()
    assert report["cashiers"][0]["total"] == 10000, "what was taken is still what was taken"
    assert report["refunded_value"] == 4000
    assert report["refunds"][0]["reason"] == "Ran out"
    assert report["grand_total"] == 6000


async def test_only_unserved_lines_are_cancelled_and_restocked(client):
    owner, order, items = await _paid(client)
    ids = {i["menu_item_id"]: n for n, i in items.items()}
    for item_id in ids:
        r = await client.patch(
            f"/api/v1/menu/items/{item_id}", json={"stock_quantity": 5}, headers=owner
        )
        assert r.status_code == 200, r.text

    r = await _refund(client, owner, order, 10000, item_ids=[i["id"] for i in items.values()])
    assert r.status_code == 201, r.text

    (after,) = await _orders(client, owner)
    assert {i["name"]: i["status"] for i in after["items"]} == {
        "Test Gin": "delivered",
        "Test Lager": "cancelled",
    }
    from sqlalchemy import select
    from app.database import AsyncSessionLocal
    from app.models.menu_item import MenuItem

    async with AsyncSessionLocal() as db:
        rows = await db.execute(select(MenuItem).where(MenuItem.id.in_(ids)))
        assert {m.name: m.stock_quantity for m in rows.scalars()} == {
            "Test Gin": 5,
            "Test Lager": 6,
        }


async def test_no_more_goes_back_than_came_in(client):
    owner, order, _ = await _paid(client)
    assert (await _refund(client, owner, order, 10001)).status_code == 400
    assert (await _refund(client, owner, order, 7000)).status_code == 201

    r = await _refund(client, owner, order, 3001)

    assert r.status_code == 400
    assert "₦3,000.00" in r.json()["detail"]
    assert await _revenue(client, owner) == 3000


async def test_two_refunds_at_once_cannot_both_empty_the_order(client):
    import asyncio

    owner, order, _ = await _paid(client)
    sent = await asyncio.gather(*(_refund(client, owner, order, 10000) for _ in range(3)))
    assert sorted(r.status_code for r in sent) == [201, 400, 400]


async def test_the_same_refund_sent_twice_is_recorded_once(client):
    owner, order, _ = await _paid(client)
    key = str(uuid.uuid4())
    for _ in range(2):
        assert (await _refund(client, owner, order, 3000, id=key)).status_code == 201
    assert await _revenue(client, owner) == 7000


@pytest.mark.parametrize(
    "bad", [{"amount": 0}, {"amount": -5}, {"amount": 0.001}, {"reason": "  "}, {"method": "favour"}]
)
async def test_a_refund_needs_an_amount_a_reason_and_a_method(client, bad):
    owner, order, _ = await _paid(client)
    r = await _refund(client, owner, order, bad.pop("amount", 100), **bad)
    assert r.status_code == 422


async def test_an_unpaid_order_cannot_be_refunded(client):
    owner, table, gin, _ = await _venue(client)
    order = (await _order(client, owner, table, [(gin, 1)])).json()
    assert (await _refund(client, owner, order, 100)).status_code == 400


async def test_only_this_venues_owner_can_refund(client):
    owner, order, _ = await _paid(client)
    stranger, *_ = await _venue(client)
    assert (await _refund(client, stranger, order, 100)).status_code == 404

    email = f"cashier-{_uniq()}@test.com"
    r = await client.post(
        "/api/v1/staff",
        json={"full_name": "Cashier", "email": email, "password": "CashierPass1!", "pin": "4821", "role": "cashier"},
        headers=owner,
    )
    assert r.status_code in (200, 201), r.text
    login = await client.post(
        "/api/v1/auth/login", json={"email": email, "password": "CashierPass1!"}
    )
    cashier = {"Authorization": f"Bearer {login.json()['access_token']}"}
    assert (await _refund(client, cashier, order, 100)).status_code == 403
    assert await _revenue(client, owner) == 10000


async def test_the_exports_show_the_refund(client):
    import csv
    import io

    from app.utils.venue_time import business_date

    owner, order, _ = await _paid(client)
    await _refund(client, owner, order, 4000)
    day = business_date().isoformat()

    async def sheet(name):
        r = await client.get(f"/api/v1/exports/{name}.csv?start={day}&end={day}", headers=owner)
        assert r.status_code == 200, r.text
        return list(csv.DictReader(io.StringIO(r.text.lstrip("\ufeff"))))

    payments = await sheet("payments")
    assert sum(float(p["Amount"]) for p in payments) == 6000
    (row,) = await sheet("orders")
    assert (row["Total"], row["Refunded"]) == ("10000.00", "4000.00")


# ── Mark fully served ────────────────────────────────────────────────────────


async def _serve(client, headers, order):
    return await client.patch(
        f"/api/v1/orders/{order['id']}/status", json={"status": "fully_served"}, headers=headers
    )


async def test_marking_an_order_served_delivers_its_items(client):
    owner, table, gin, lager = await _venue(client)
    order = (await _order(client, owner, table, [(gin, 1), (lager, 1)])).json()
    voided = order["items"][0]["id"]
    await client.patch(
        f"/api/v1/orders/items/{voided}/status", json={"status": "cancelled"}, headers=owner
    )

    r = await _serve(client, owner, order)

    assert r.status_code == 200, r.text
    assert r.json()["status"] == "fully_served"
    assert sorted(i["status"] for i in r.json()["items"]) == ["cancelled", "delivered"]


async def test_serving_a_paid_order_does_not_reopen_it(client):
    owner, order, _ = await _paid(client)
    r = await _serve(client, owner, order)
    assert r.json()["status"] == "paid"
    assert {i["status"] for i in r.json()["items"]} == {"delivered"}


async def test_another_venue_cannot_mark_it_served(client):
    owner, order, _ = await _paid(client)
    stranger, *_ = await _venue(client)
    assert (await _serve(client, stranger, order)).status_code == 404


async def test_the_status_cannot_be_set_to_paid_by_hand(client):
    owner, table, gin, _ = await _venue(client)
    order = (await _order(client, owner, table, [(gin, 1)])).json()
    r = await client.patch(
        f"/api/v1/orders/{order['id']}/status", json={"status": "paid"}, headers=owner
    )
    assert r.status_code == 422


async def test_a_cancelled_item_is_not_a_best_seller(client):
    owner, table, gin, lager = await _venue(client)
    order = (await _order(client, owner, table, [(gin, 1), (lager, 3)])).json()
    line = next(i for i in order["items"] if i["name"] == "Test Lager")
    r = await client.patch(
        f"/api/v1/orders/items/{line['id']}/status",
        json={"status": "cancelled"},
        headers=owner,
    )
    assert r.status_code == 200, r.text

    tonight = (await client.get("/api/v1/analytics/tonight", headers=owner)).json()

    assert [i["name"] for i in tonight["top_items"]] == ["Test Gin"]
