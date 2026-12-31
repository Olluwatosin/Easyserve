"""One bill for a table, however many phones ordered."""
import asyncio
import uuid

import pytest

# Same venue, guests and orders as the refund tests; pytest needs the fixtures
# by name in this module.
from test_refunds import _order, _schema, _venue, client  # noqa: F401

pytestmark = pytest.mark.asyncio(loop_scope="module")

API = "/api/v1"


async def _menu(client, table, session):
    r = await client.get(f"{API}/customer/menu/{table['qr_token']}", params={"session_token": session})
    return r.json()


async def _join(client, table, session, bill_id):
    return await client.post(
        f"{API}/customer/bills/{table['qr_token']}/join",
        json={"session_token": session, "bill_id": bill_id},
    )


async def _bill(client, session):
    return (await client.get(f"{API}/customer/orders/{session}")).json()


async def _cash(client, owner, orders, amount=None):
    return await client.post(
        f"{API}/payments/cash",
        json={
            "order_ids": [o["id"] for o in orders],
            "amount": sum(o["amount_due"] for o in orders) if amount is None else amount,
            "cash_confirmed": True,
        },
        headers=owner,
    )


async def _pass(client, session):
    r = await client.get(f"{API}/customer/exit-pass/{session}")
    return r.json() if r.status_code == 200 else None


async def _party(client):
    """Ada and Bayo at one table, on one bill, with a ₦5,000 drink each."""
    owner, table, gin, lager = await _venue(client)
    ada, bayo = f"ada-{uuid.uuid4()}", f"bayo-{uuid.uuid4()}"
    a = (await _order(client, owner, table, [(gin, 1)], session_token=ada, customer_phone="08011112222")).json()
    offered = (await _menu(client, table, bayo))["open_bills"]
    r = await _join(client, table, bayo, offered[0]["bill_id"])
    assert r.status_code == 204, r.text
    b = (await _order(client, owner, table, [(lager, 1)], session_token=bayo)).json()
    return owner, table, gin, (ada, a), (bayo, b)


async def test_nobody_is_put_on_a_bill_without_asking(client):
    owner, table, gin, lager = await _venue(client)
    a = (await _order(client, owner, table, [(gin, 1)], session_token="stranger-1" + table["id"])).json()
    b = (await _order(client, owner, table, [(lager, 1)], session_token="stranger-2" + table["id"])).json()
    assert a["bill_id"] != b["bill_id"]


async def test_the_offer_says_nothing_about_what_was_ordered(client):
    owner, table, gin, _ = await _venue(client)
    await _order(client, owner, table, [(gin, 2)], session_token="first-one-" + table["id"])
    [offer] = (await _menu(client, table, "just-sat-down"))["open_bills"]
    assert set(offer) == {"bill_id", "started_at", "items"}
    assert offer["items"] == 2


async def test_friends_on_one_bill_see_everything_but_not_each_others_details(client):
    _, _, _, (ada, _), (bayo, _) = await _party(client)
    seen = await _bill(client, bayo)
    assert [o["placed_by"] for o in seen] == ["guest", "you"]
    assert seen[0]["session_token"] == "" and seen[0]["customer_phone"] is None
    assert ada not in str(seen)
    assert len(await _bill(client, ada)) == 2


async def test_joining_brings_what_was_already_ordered(client):
    owner, table, gin, lager = await _venue(client)
    one, two = f"one-{uuid.uuid4()}", f"two-{uuid.uuid4()}"
    a = (await _order(client, owner, table, [(gin, 1)], session_token=one)).json()
    await _order(client, owner, table, [(lager, 1)], session_token=two)

    offer = (await client.get(f"{API}/customer/open-bills/{two}")).json()
    assert offer["qr_token"] == table["qr_token"]
    assert [b["bill_id"] for b in offer["bills"]] == [a["bill_id"]]
    await _join(client, table, two, a["bill_id"])

    assert len(await _bill(client, one)) == 2
    assert (await client.get(f"{API}/customer/open-bills/{two}")).json()["bills"] == []


async def test_a_bill_at_another_table_cannot_be_joined(client):
    owner, _, _, (_, a), _ = await _party(client)
    _, elsewhere, *_ = await _venue(client)
    r = await _join(client, elsewhere, "someone-else", a["bill_id"])
    assert r.status_code == 409
    assert await _bill(client, "someone-else") == []


async def test_a_round_the_waiter_took_goes_on_the_only_open_bill(client):
    owner, table, gin, (ada, a), _ = await _party(client)
    r = await _order(client, owner, table, [(gin, 1)], by="staff")
    assert r.json()["bill_id"] == a["bill_id"]
    assert (await _bill(client, ada))[-1]["placed_by"] == "staff"


async def test_with_two_bills_open_the_waiters_round_is_not_guessed(client):
    owner, table, gin, lager = await _venue(client)
    a = (await _order(client, owner, table, [(gin, 1)], session_token="p1-" + table["id"])).json()
    b = (await _order(client, owner, table, [(gin, 1)], session_token="p2-" + table["id"])).json()
    c = (await _order(client, owner, table, [(lager, 1)], by="staff")).json()
    assert c["bill_id"] not in (a["bill_id"], b["bill_id"])


async def test_one_payment_settles_the_table_and_everybody_can_leave(client):
    owner, _, _, (ada, a), (bayo, b) = await _party(client)
    r = await _cash(client, owner, [a, b])
    assert r.status_code == 201, r.text

    assert {o["status"] for o in await _bill(client, ada)} == {"paid"}
    passes = [await _pass(client, s) for s in (ada, bayo)]
    assert [p["status"] for p in passes] == ["valid", "valid"]
    assert passes[0]["short_code"] != passes[1]["short_code"]
    tonight = (await client.get(f"{API}/analytics/tonight", headers=owner)).json()
    assert tonight["today_revenue"] == 10000


async def test_less_than_the_whole_bill_is_refused(client):
    owner, _, _, (ada, a), (_, b) = await _party(client)
    r = await _cash(client, owner, [a, b], amount=9999)
    assert r.status_code == 400
    assert {o["status"] for o in await _bill(client, ada)} == {"open"}


async def test_a_friend_can_pay_their_part_and_go(client):
    owner, _, _, (ada, a), (bayo, b) = await _party(client)
    assert (await _cash(client, owner, [b])).status_code == 201

    assert (await _pass(client, bayo))["status"] == "valid"
    assert [o["id"] for o in await _bill(client, bayo)] == [b["id"]]
    left = await _bill(client, ada)
    assert [(o["id"], o["amount_due"]) for o in left] == [(a["id"], 5000)]


async def test_paying_one_of_your_own_two_rounds_does_not_let_you_out(client):
    owner, table, gin, (ada, a), (_, b) = await _party(client)
    [line] = a["items"]
    await client.patch(
        f"{API}/orders/items/{line['id']}/status", json={"status": "delivered"}, headers=owner
    )
    await _order(client, owner, table, [(gin, 1)], session_token=ada)
    await _cash(client, owner, [a])
    assert (await _pass(client, ada))["status"] == "unpaid"


async def test_a_round_for_anybody_on_the_bill_pauses_every_pass(client):
    owner, table, gin, (ada, a), (bayo, b) = await _party(client)
    await _cash(client, owner, [a, b])
    await _order(client, owner, table, [(gin, 1)], session_token=bayo)
    code = (await _pass(client, ada))["short_code"]
    r = await client.post(f"{API}/exit-pass/scan/{code}", headers=owner)
    assert r.json()["status"] == "unpaid", r.text


async def test_orders_on_different_bills_cannot_be_paid_together(client):
    owner, table, gin, lager = await _venue(client)
    a = (await _order(client, owner, table, [(gin, 1)], session_token="d1-" + table["id"])).json()
    b = (await _order(client, owner, table, [(lager, 1)], session_token="d2-" + table["id"])).json()
    assert (await _cash(client, owner, [a, b])).status_code == 400


async def test_one_transfer_for_two_orders_is_one_thing_to_check(client):
    owner, _, _, (_, a), (_, b) = await _party(client)
    r = await client.post(
        f"{API}/payments",
        json={"order_ids": [a["id"], b["id"]], "amount": 10000, "method": "transfer",
              "transfer_reference": "GTB/123456"},
        headers=owner,
    )
    assert r.status_code == 201, r.text
    report = (await client.get(f"{API}/analytics/shift-report", headers=owner)).json()
    assert report["unverified_count"] == 1
    assert report["unverified_transfers"][0]["amount"] == 10000
    assert report["cashiers"][0]["count"] == 1


async def test_paying_and_ordering_at_once_never_loses_the_new_round(client):
    owner, table, gin, (ada, a), (bayo, b) = await _party(client)
    paid, added = await asyncio.gather(
        _cash(client, owner, [b]),
        _order(client, owner, table, [(gin, 1)], session_token=bayo, client_request_id=str(uuid.uuid4())),
    )
    assert added.status_code == 200, added.text
    # Either the round came first and the cashier was asked for more, or the
    # payment did and the round is owed. Never paid up with a round missing.
    owed = sum(o["amount_due"] for o in await _bill(client, bayo) if o["status"] != "paid")
    assert owed > 0 and paid.status_code in (201, 400)
    seen = (await _pass(client, bayo)) or {"status": "unpaid"}
    assert seen["status"] == "unpaid"


async def test_two_cashiers_cannot_both_take_the_same_bill(client):
    owner, _, _, (_, a), (_, b) = await _party(client)
    r = await asyncio.gather(_cash(client, owner, [a, b]), _cash(client, owner, [b, a]))
    assert sorted(x.status_code for x in r) == [201, 400]


async def test_friends_ordering_and_joining_at_once_lose_nothing(client):
    owner, table, gin, (ada, a), _ = await _party(client)
    late = f"late-{uuid.uuid4()}"
    await asyncio.gather(
        _join(client, table, late, a["bill_id"]),
        *[
            _order(client, owner, table, [(gin, 1)], session_token=s, client_request_id=str(uuid.uuid4()))
            for s in (ada, late, late)
        ],
    )
    bill = await _bill(client, ada)
    assert sum(o["amount_due"] for o in bill) == 25000
    assert len(await _bill(client, late)) == len(bill)


# ── Paying online ────────────────────────────────────────────────────────────


@pytest.fixture
def checkout(monkeypatch):
    from app.services import paystack_service

    asked = {}

    async def initialize_transaction(**kw):
        asked.update(kw)
        return "https://checkout.test/x"

    monkeypatch.setattr(paystack_service, "initialize_transaction", initialize_transaction)
    return asked


async def _pay_online(client, session, orders):
    return await client.post(
        f"{API}/customer/pay/{session}", json={"order_ids": [o["id"] for o in orders]}
    )


async def _arrives(reference, naira):
    from app.database import AsyncSessionLocal
    from app.services.payment_service import confirm_gateway_payment

    async with AsyncSessionLocal() as db:
        await confirm_gateway_payment(db, reference, naira * 100)


async def test_one_guest_pays_online_for_everybody(client, checkout):
    owner, _, _, (ada, a), (bayo, b) = await _party(client)
    r = await _pay_online(client, bayo, [a, b])
    assert r.json()["amount"] == 10000 and checkout["amount_kobo"] == 1000000

    # The provider sends the same notice more than once, sometimes at once.
    ref = r.json()["reference"]
    await asyncio.gather(_arrives(ref, 10000), _arrives(ref, 10000))
    await _arrives(ref, 10000)

    assert (await _pass(client, ada))["status"] == "valid"
    tonight = (await client.get(f"{API}/analytics/tonight", headers=owner)).json()
    assert tonight["today_revenue"] == 10000


async def test_a_short_online_payment_leaves_only_the_rest_to_pay(client, checkout):
    owner, _, _, (ada, a), (bayo, b) = await _party(client)
    ref = (await _pay_online(client, ada, [a, b])).json()["reference"]
    await _arrives(ref, 7000)
    due = {o["id"]: o["amount_due"] for o in await _bill(client, bayo) if o["status"] != "paid"}
    assert due == {b["id"]: 3000}
    tonight = (await client.get(f"{API}/analytics/tonight", headers=owner)).json()
    assert tonight["today_revenue"] == 7000


async def test_money_that_arrives_after_cash_was_taken_is_still_recorded(client, checkout):
    owner, _, _, (ada, a), (_, b) = await _party(client)
    ref = (await _pay_online(client, ada, [a, b])).json()["reference"]
    await _cash(client, owner, [a, b])
    await _arrives(ref, 10000)
    tonight = (await client.get(f"{API}/analytics/tonight", headers=owner)).json()
    assert tonight["today_revenue"] == 20000  # Paid twice: the owner has to see it to refund it.


async def test_somebody_not_on_the_bill_cannot_open_a_checkout_for_it(client, checkout):
    _, _, _, (_, a), _ = await _party(client)
    assert (await _pay_online(client, "somebody-else", [a])).status_code == 404
