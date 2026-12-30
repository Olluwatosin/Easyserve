"""A payment has to cover the bill, however the bill was shared.

Recording a payment marks the whole order paid and issues an exit pass. Payments
flagged as split skipped the amount check, so N1 settled any bill and the table
walked out with a valid pass. The app never sends that flag, but the API took it
from anyone allowed to record a payment.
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


async def _unpaid_order(client):
    """N10,000 of drinks at a venue charging 10% service and 7.5% VAT."""
    r = await client.post(
        "/api/v1/auth/register",
        json={
            "venue_name": f"Split {_uniq()}",
            "full_name": "Owner",
            "email": f"owner-{_uniq()}@test.com",
            "password": "OwnerPass123!",
        },
    )
    owner = {"Authorization": f"Bearer {r.json()['access_token']}"}
    r = await client.patch(
        "/api/v1/venues/me",
        json={"service_charge_pct": 10, "vat_pct": 7.5},
        headers=owner,
    )
    assert r.status_code == 200, r.text
    table = (
        await client.post("/api/v1/tables", json={"label": "VIP 1"}, headers=owner)
    ).json()
    cat = (
        await client.post(
            "/api/v1/menu/categories", json={"name": "Drinks"}, headers=owner
        )
    ).json()
    item = (
        await client.post(
            "/api/v1/menu/items",
            json={
                "category_id": cat["id"],
                "name": "Test Gin",
                "price": 10000,
                "item_type": "drink",
            },
            headers=owner,
        )
    ).json()
    order = (
        await client.post(
            f"/api/v1/customer/orders/{table['qr_token']}",
            json={"items": [{"menu_item_id": item["id"], "quantity": 1}]},
        )
    ).json()
    assert order["grand_total"] == 11825
    return owner, order


async def _pay(client, owner, order, amount, **extra):
    return await client.post(
        "/api/v1/payments",
        json={"order_id": order["id"], "amount": amount, "method": "pos", **extra},
        headers=owner,
    )


async def _assert_still_owing(client, owner, order):
    now = (await client.get(f"/api/v1/orders/{order['id']}", headers=owner)).json()
    assert now["status"] != "paid"
    r = await client.get(f"/api/v1/payments/{order['id']}", headers=owner)
    assert r.status_code == 404, "a refused payment must not be recorded"
    r = await client.get(f"/api/v1/customer/exit-pass/{order['session_token']}")
    assert r.status_code == 404, "a refused payment must not let the table out"


@pytest.mark.parametrize("is_split", [True, False])
@pytest.mark.parametrize("amount", [1, 10000, 11824.99, 0, -11825])
async def test_a_payment_short_of_the_total_is_refused(client, amount, is_split):
    """10,000 is the subtotal: covering the drinks but not the charges is short."""
    owner, order = await _unpaid_order(client)

    r = await _pay(client, owner, order, amount, is_split=is_split)

    assert r.status_code == 400, r.text
    assert "less than the amount due" in r.json()["detail"]
    await _assert_still_owing(client, owner, order)


async def test_the_breakdown_does_not_stand_in_for_the_amount(client):
    """What the shares claim to add up to is not money received."""
    owner, order = await _unpaid_order(client)

    r = await _pay(
        client, owner, order, 1, is_split=True, split_data={"Ada": 6000, "Bola": 5825}
    )

    assert r.status_code == 400, r.text
    await _assert_still_owing(client, owner, order)


@pytest.mark.parametrize("path", ["", "/cash"])
async def test_an_amount_that_is_not_a_number_is_refused(client, path):
    """NaN is not less than the total, so it slips past a `<` check."""
    owner, order = await _unpaid_order(client)

    r = await client.post(
        f"/api/v1/payments{path}",
        json={
            "order_id": order["id"],
            "amount": "NaN",
            "method": "pos",
            "cash_confirmed": True,
        },
        headers=owner,
    )

    assert r.status_code == 422, r.text
    await _assert_still_owing(client, owner, order)


async def test_a_split_that_covers_the_bill_settles_it(client):
    owner, order = await _unpaid_order(client)
    shares = {"Ada": 6000, "Bola": 5825}

    r = await _pay(client, owner, order, 11825, is_split=True, split_data=shares)

    assert r.status_code == 201, r.text
    assert r.json()["payment"]["is_split"] is True
    assert r.json()["payment"]["split_data"] == shares
    assert r.json()["exit_pass"]["token"]
    now = (await client.get(f"/api/v1/orders/{order['id']}", headers=owner)).json()
    assert now["status"] == "paid"
