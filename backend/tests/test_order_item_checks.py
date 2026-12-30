"""What may go on a bill.

Two ways a round could be wrong and still be accepted. A quantity of -3 took
money off the bill, so an order could come to less than nothing. And an item the
bar had taken off sale could still be ordered from a menu page opened earlier,
because only the menu checked and the order did not.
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


@pytest.mark.parametrize("by", ["guest", "staff"])
@pytest.mark.parametrize("quantity", [-3, 0])
async def test_a_quantity_below_one_is_refused(client, by, quantity):
    owner, table, gin, _ = await _venue(client)

    r = await _order(client, owner, table, [(gin, quantity)], by=by)

    assert r.status_code == 422, r.text
    assert await _orders(client, owner) == []


async def test_a_negative_line_cannot_reduce_a_bill_already_running(client):
    owner, table, gin, lager = await _venue(client)
    first = (await _order(client, owner, table, [(gin, 2)])).json()

    r = await _order(
        client, owner, table, [(lager, 1), (gin, -2)], session_token=first["session_token"]
    )

    assert r.status_code == 422, r.text
    [order] = await _orders(client, owner)
    assert order["grand_total"] == 10000


@pytest.mark.parametrize("by", ["guest", "staff"])
async def test_an_item_off_sale_is_refused_by_name(client, by):
    """The whole round is refused, not part of it, so nobody waits for a drink
    that was quietly left out."""
    owner, table, gin, lager = await _venue(client)
    await _take_off_sale(client, owner, gin)

    r = await _order(client, owner, table, [(gin, 1), (lager, 1)], by=by)

    assert r.status_code == 409, r.text
    assert "Test Gin is not available" in r.json()["detail"]
    assert "Test Lager" not in r.json()["detail"]
    assert await _orders(client, owner) == []


async def test_every_item_off_sale_is_named_once(client):
    owner, table, gin, lager = await _venue(client)
    await _take_off_sale(client, owner, gin)
    await _take_off_sale(client, owner, lager)

    r = await _order(client, owner, table, [(gin, 1), (lager, 1), (gin, 1)])

    assert r.json()["detail"].startswith("Test Gin, Test Lager are not available")


async def test_a_replay_of_an_accepted_order_still_succeeds(client):
    """The guest's phone may resend a round it never heard back about. That round
    exists, so the drink selling out since must not turn it into a refusal."""
    owner, table, gin, _ = await _venue(client)
    key = _uniq()
    first = (await _order(client, owner, table, [(gin, 1)], client_request_id=key)).json()
    await _take_off_sale(client, owner, gin)

    r = await _order(client, owner, table, [(gin, 1)], client_request_id=key)

    assert r.status_code == 200, r.text
    assert r.json()["id"] == first["id"]
    assert len(await _orders(client, owner)) == 1


# ── The same round arriving twice ────────────────────────────────────────────


async def _two_rounds(client, owner, table, gin, copies, together):
    """A first round, then `copies` of one second round on the same visit."""
    import asyncio

    visit = _uniq()
    first = await _order(
        client, owner, table, [(gin, 1)], session_token=visit, client_request_id=_uniq()
    )
    key = _uniq()

    def second():
        return _order(
            client, owner, table, [(gin, 2)], session_token=visit, client_request_id=key
        )

    if together:
        sent = await asyncio.gather(*(second() for _ in range(copies)))
    else:
        sent = [await second() for _ in range(copies)]
    assert [r.status_code for r in sent] == [200] * copies, [r.text for r in sent]
    assert {r.json()["id"] for r in sent} == {first.json()["id"]}
    return (await _orders(client, owner))[0]


@pytest.mark.parametrize("together", [False, True])
async def test_a_resent_second_round_is_added_once(client, together):
    owner, table, gin, _ = await _venue(client)

    order = await _two_rounds(client, owner, table, gin, copies=3, together=together)

    assert sorted(i["quantity"] for i in order["items"]) == [1, 2]
    assert order["total_amount"] == 15000


async def test_two_different_second_rounds_are_both_added(client):
    owner, table, gin, _ = await _venue(client)
    visit = _uniq()
    for _ in range(3):
        r = await _order(
            client, owner, table, [(gin, 1)], session_token=visit, client_request_id=_uniq()
        )
        assert r.status_code == 200, r.text

    (order,) = await _orders(client, owner)
    assert order["total_amount"] == 15000


# ── Cancelled means cancelled ────────────────────────────────────────────────


@pytest.mark.parametrize("status", ["pending", "preparing", "ready", "delivered"])
async def test_a_cancelled_item_cannot_be_brought_back(client, status):
    """Its price is off the bill, so serving it would be giving it away."""
    owner, table, gin, _ = await _venue(client)
    order = (await _order(client, owner, table, [(gin, 1)])).json()
    url = f"/api/v1/orders/items/{order['items'][0]['id']}/status"
    for _ in range(2):  # a repeated cancel is harmless
        r = await client.patch(url, json={"status": "cancelled"}, headers=owner)
        assert r.status_code == 200, r.text

    r = await client.patch(url, json={"status": status}, headers=owner)

    assert r.status_code == 409
    assert "Test Gin was cancelled" in r.json()["detail"]
    (after,) = await _orders(client, owner)
    assert after["items"][0]["status"] == "cancelled"
    assert after["status"] == "open"
