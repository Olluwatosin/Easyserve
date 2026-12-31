"""One bill for a table, however many phones ordered.

An order still belongs to the phone that placed it. A bill is the set of orders
settled together, and a phone is on one bill at a time.

Nobody is put on a bill by sitting down. Two parties can share a long table, and
a new party must not inherit what the last one walked out on, so a guest is
asked. A round taken by staff has nobody to ask: it goes on the table's bill
when there is exactly one, and otherwise stands alone.

Anything that moves orders between bills, or adds one, holds the table's row
first (`lock_table`), so two phones cannot pass each other.
"""
import uuid

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.bill_guest import BillGuest
from app.models.order import Order
from app.models.table import Table
from app.services.ws_manager import manager
from app.utils.venue_time import business_date

SETTLED = ("paid", "cancelled")


async def lock_table(db: AsyncSession, qr_token: str) -> Table | None:
    result = await db.execute(
        select(Table)
        .where(Table.qr_token == qr_token, Table.is_active == True)
        # NO KEY UPDATE: orders reference this row, and a full lock would make
        # every other write that points at the table wait too.
        .with_for_update(key_share=True)
    )
    return result.scalar_one_or_none()


async def bill_of(db: AsyncSession, venue_id: str, session_token: str) -> str | None:
    result = await db.execute(
        select(BillGuest.bill_id).where(
            BillGuest.venue_id == venue_id, BillGuest.session_token == session_token
        )
    )
    found = result.scalar_one_or_none()
    if found:
        return found
    # Ordered in the minute between the migration and the new version starting.
    result = await db.execute(
        select(Order.bill_id)
        .where(Order.venue_id == venue_id, Order.session_token == session_token)
        .order_by(Order.created_at.desc())
        .limit(1)
    )
    return result.scalar_one_or_none()


async def put_on_bill(db: AsyncSession, venue_id: str, session_token: str, bill_id: str) -> None:
    await db.execute(
        insert(BillGuest)
        .values(venue_id=venue_id, session_token=session_token, bill_id=bill_id)
        .on_conflict_do_update(
            index_elements=["venue_id", "session_token"], set_={"bill_id": bill_id}
        )
    )


async def orders_on_bill(db: AsyncSession, venue_id: str, bill_id: str) -> list[Order]:
    result = await db.execute(
        select(Order)
        .where(Order.venue_id == venue_id, Order.bill_id == bill_id)
        .options(selectinload(Order.items), selectinload(Order.table))
        .order_by(Order.created_at.asc())
    )
    return list(result.scalars().all())


async def open_bills(
    db: AsyncSession, venue_id: str, table_id: str, besides: str | None = None
) -> list[dict]:
    """Tonight's unpaid bills at a table, oldest first.

    Only what somebody needs to recognise their own: when it started and how
    much is on it. The items and the amount are for people who have joined.
    """
    result = await db.execute(
        select(Order)
        .where(
            Order.venue_id == venue_id,
            Order.table_id == table_id,
            Order.business_date == business_date(),
            Order.status.not_in(SETTLED),
        )
        .options(selectinload(Order.items))
        .order_by(Order.created_at.asc())
    )
    bills: dict[str, dict] = {}
    for o in result.scalars().all():
        if o.bill_id == besides or o.amount_due <= 0:
            continue
        b = bills.setdefault(o.bill_id, {"bill_id": o.bill_id, "started_at": o.created_at, "items": 0})
        b["items"] += sum(i.quantity for i in o.items if i.status != "cancelled")
    return list(bills.values())


async def bill_for_new_order(
    db: AsyncSession, table: Table, session_token: str, taken_by_staff: bool
) -> str:
    """The bill a new order goes on. The table must be locked."""
    if taken_by_staff:
        found = await open_bills(db, table.venue_id, table.id)
        return found[0]["bill_id"] if len(found) == 1 else str(uuid.uuid4())

    bill_id = await bill_of(db, table.venue_id, session_token) or str(uuid.uuid4())
    await put_on_bill(db, table.venue_id, session_token, bill_id)
    return bill_id


async def join_bill(db: AsyncSession, qr_token: str, session_token: str, bill_id: str) -> None:
    """Put a guest on a bill at their table, along with anything on their own.

    The whole of their bill moves, not only their orders: whoever they were
    already sharing with is part of the same party.
    """
    table = await lock_table(db, qr_token)
    if table is None:
        raise HTTPException(status_code=404, detail="Table not found")

    mine = await bill_of(db, table.venue_id, session_token)
    if mine == bill_id:
        return
    if bill_id not in {b["bill_id"] for b in await open_bills(db, table.venue_id, table.id)}:
        raise HTTPException(
            status_code=409, detail="That bill has just been paid or closed. Your orders are on their own bill"
        )

    if mine:
        for model in (Order, BillGuest):
            await db.execute(
                update(model)
                .where(model.venue_id == table.venue_id, model.bill_id == mine)
                .values(bill_id=bill_id)
            )
    venue_id = table.venue_id
    await put_on_bill(db, venue_id, session_token, bill_id)
    await db.commit()
    await notify_bill(db, venue_id, bill_id, "bill_joined", {}, besides=session_token)
    # The cashier's queue is grouped by bill.
    await manager.broadcast_staff(venue_id, "bill_changed", {"bill_id": bill_id})


async def release_settled(db: AsyncSession, venue_id: str, bill_id: str, orders: list[Order]) -> str:
    """Let guests who have paid for everything of theirs off a bill others still owe.

    Friends can share a bill and one of them can pay their part and go. Left on
    it, their exit pass would answer for what the others have not paid.

    Returns the bill the paid orders are on afterwards.
    """
    result = await db.execute(
        select(Order).where(
            Order.venue_id == venue_id, Order.bill_id == bill_id, Order.status.not_in(SETTLED)
        )
    )
    staying = {o.session_token for o in result.scalars().all() if o.amount_due > 0}
    leaving = {o.session_token for o in orders} - staying
    if not staying or not leaving:
        return bill_id

    own = str(uuid.uuid4())
    for model in (Order, BillGuest):
        await db.execute(
            update(model)
            .where(
                model.venue_id == venue_id,
                model.bill_id == bill_id,
                model.session_token.in_(leaving),
            )
            .values(bill_id=own)
        )
    return own


async def notify_bill(
    db: AsyncSession,
    venue_id: str,
    bill_id: str,
    event: str,
    data: dict,
    besides: str | None = None,
) -> None:
    """Tell every phone on a bill, so they all show the same thing."""
    result = await db.execute(
        select(BillGuest.session_token).where(
            BillGuest.venue_id == venue_id, BillGuest.bill_id == bill_id
        )
    )
    for token in result.scalars().all():
        if token != besides:
            await manager.send_to_customer(token, event, data)
