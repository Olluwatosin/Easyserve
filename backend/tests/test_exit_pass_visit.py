"""A pass lets a person out, so it has to answer for the whole visit.

It was issued per order and checked per order. A guest who paid, ordered again
and walked to the door had a valid pass and an unpaid round. And a guest who
paid and stayed for ten minutes had an expired one, with nobody able to replace
it: the order was paid, so the cashier could do nothing with it.
"""
import os
import uuid
from datetime import datetime, timedelta, timezone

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


class Visit:
    """One venue, one table, one guest, and the people they deal with."""

    @classmethod
    async def start(cls, client):
        v = cls()
        v.client = client
        r = await client.post(
            "/api/v1/auth/register",
            json={
                "venue_name": f"Visit {_uniq()}",
                "full_name": "Owner",
                "email": f"owner-{_uniq()}@test.com",
                "password": "OwnerPass123!",
            },
        )
        v.owner = {"Authorization": f"Bearer {r.json()['access_token']}"}
        v.table = await v.add_table("VIP 1")
        cat = await v.post("/menu/categories", {"name": "Drinks"})
        v.item = await v.post(
            "/menu/items",
            {"category_id": cat["id"], "name": "Test Lager", "price": 2500, "item_type": "drink"},
        )
        v.guest = _uniq()
        return v

    async def post(self, path, body=None):
        r = await self.client.post(f"/api/v1{path}", json=body, headers=self.owner)
        assert r.status_code < 300, r.text
        return r.json()

    async def add_table(self, label):
        return await self.post("/tables", {"label": label})

    async def order(self, guest=None, table=None):
        return await self.post(
            f"/customer/orders/{(table or self.table)['qr_token']}",
            {
                "items": [{"menu_item_id": self.item["id"], "quantity": 1}],
                "session_token": guest or self.guest,
            },
        )

    async def staff_order(self):
        return await self.post(
            "/orders",
            {
                "table_id": self.table["id"],
                "items": [{"menu_item_id": self.item["id"], "quantity": 1}],
            },
        )

    async def pay(self, order):
        return await self.post(
            "/payments/cash",
            {"order_id": order["id"], "amount": order["grand_total"], "cash_confirmed": True},
        )

    async def shown(self, guest=None):
        r = await self.client.get(f"/api/v1/customer/exit-pass/{guest or self.guest}")
        return r.json()

    async def scan(self, code):
        return await self.post(f"/exit-pass/scan/{code}")

    async def renew(self, order):
        return await self.client.post(
            f"/api/v1/exit-pass/{order['id']}/renew", headers=self.owner
        )

    async def expired(self):
        r = await self.client.get("/api/v1/exit-pass/expired", headers=self.owner)
        assert r.status_code == 200, r.text
        return r.json()


async def _expire(order):
    from sqlalchemy import update

    from app.database import AsyncSessionLocal
    from app.models.exit_pass import ExitPass

    async with AsyncSessionLocal() as db:
        await db.execute(
            update(ExitPass)
            .where(ExitPass.order_id == order["id"])
            .values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1))
        )
        await db.commit()


# ── A second round ──────────────────────────────────────────────────────────


async def test_a_second_round_pauses_the_pass_until_it_is_paid(client):
    v = await Visit.start(client)
    await v.pay(await v.order())
    code = (await v.shown())["short_code"]
    second = await v.order()

    assert (await v.shown())["status"] == "unpaid"
    refused = await v.scan(code)
    assert refused["status"] == "unpaid"
    assert "₦2,500" in refused["message"]

    await v.pay(second)

    # Being turned back did not spend it.
    assert (await v.shown())["status"] == "valid"
    assert (await v.scan(code))["status"] == "valid"


async def test_a_voided_second_round_does_not_hold_the_guest(client):
    v = await Visit.start(client)
    await v.pay(await v.order())
    second = await v.order()
    r = await client.patch(
        f"/api/v1/orders/items/{second['items'][0]['id']}/status",
        json={"status": "cancelled"},
        headers=v.owner,
    )
    assert r.status_code == 200, r.text

    assert (await v.scan((await v.shown())["short_code"]))["status"] == "valid"


async def test_the_door_is_told_about_another_unpaid_bill_at_the_table(client):
    """Not refused: it may be a friend paying for themselves."""
    v = await Visit.start(client)
    await v.pay(await v.order())
    await v.order(guest=_uniq())

    r = await v.scan((await v.shown())["short_code"])

    assert r["status"] == "valid"
    assert "₦2,500" in r["warning"]


async def test_a_round_taken_by_staff_is_flagged_too(client):
    """It has no link to the guest's phone, so the table is all there is to go on."""
    v = await Visit.start(client)
    await v.pay(await v.order())
    await v.staff_order()

    assert (await v.scan((await v.shown())["short_code"]))["warning"]


async def test_another_table_owing_is_not_mentioned(client):
    v = await Visit.start(client)
    await v.pay(await v.order())
    await v.order(guest=_uniq(), table=await v.add_table("VIP 2"))

    r = await v.scan((await v.shown())["short_code"])

    assert r["status"] == "valid"
    assert r["warning"] is None


# ── Renewing ────────────────────────────────────────────────────────────────


async def test_an_expired_pass_can_be_renewed(client):
    v = await Visit.start(client)
    order = await v.order()
    await v.pay(order)
    old = (await v.shown())["short_code"]
    await _expire(order)

    [listed] = await v.expired()
    assert listed["order_id"] == order["id"]
    assert listed["table_label"] == "VIP 1"
    assert listed["amount"] == 2500

    r = await v.renew(order)

    assert r.status_code == 200, r.text
    assert r.json()["status"] == "valid"
    assert (await v.shown())["short_code"] == r.json()["short_code"] != old
    assert await v.expired() == []
    # One way out, not two.
    assert (await v.scan(old))["status"] == "invalid"
    assert (await v.scan(r.json()["short_code"]))["status"] == "valid"


async def test_renewing_twice_keeps_the_same_code(client):
    v = await Visit.start(client)
    order = await v.order()
    await v.pay(order)
    await _expire(order)

    first = (await v.renew(order)).json()
    second = (await v.renew(order)).json()

    assert second["short_code"] == first["short_code"]


async def test_a_used_pass_is_not_renewed(client):
    v = await Visit.start(client)
    order = await v.order()
    await v.pay(order)
    await v.scan((await v.shown())["short_code"])

    assert (await v.renew(order)).status_code == 400
    assert await v.expired() == []


async def test_a_guest_who_owes_is_not_renewed(client):
    v = await Visit.start(client)
    order = await v.order()
    await v.pay(order)
    await _expire(order)
    await v.order()

    r = await v.renew(order)

    assert r.status_code == 400
    assert "₦2,500" in r.json()["detail"]


async def test_a_guest_with_a_working_pass_is_not_listed(client):
    """Two rounds paid separately: the first pass lapsing does not matter."""
    v = await Visit.start(client)
    first = await v.order()
    await v.pay(first)
    await v.pay(await v.order())
    await _expire(first)

    assert (await v.shown())["status"] == "valid"
    assert await v.expired() == []


async def test_another_venue_cannot_see_or_renew_it(client):
    v, other = await Visit.start(client), await Visit.start(client)
    order = await v.order()
    await v.pay(order)
    await _expire(order)

    assert await other.expired() == []
    assert (await other.renew(order)).status_code == 404


async def test_the_door_cannot_renew_passes(client):
    """Whoever checks passes must not also be able to make them."""
    v = await Visit.start(client)
    order = await v.order()
    await v.pay(order)
    await _expire(order)
    venue = (await client.get("/api/v1/venues/me", headers=v.owner)).json()
    await v.post(
        "/staff",
        {
            "full_name": "Olu",
            "email": f"door-{_uniq()}@test.com",
            "password": "StaffPass123!",
            "role": "security",
            "pin": "5555",
        },
    )
    login = await client.post(
        "/api/v1/auth/pin-login", json={"venue_slug": venue["slug"], "pin": "5555"}
    )
    door = {"Authorization": f"Bearer {login.json()['access_token']}"}

    r = await client.post(f"/api/v1/exit-pass/{order['id']}/renew", headers=door)

    assert r.status_code == 403
