from datetime import datetime, timedelta, timezone
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

import secrets

from sqlalchemy import or_

from app.models.bill_guest import BillGuest
from app.models.exit_pass import ExitPass
from app.models.order import Order
from app.models.venue import Venue
from app.schemas.exit_pass import ScanResult
from app.services.audit_service import log_action
from app.services.bill_service import notify_bill
from app.services.ws_manager import manager
from app.utils.security import generate_exit_pass_token
from app.utils.venue_time import LAGOS, business_day_start


#: No I, O, 0 or 1: this is read off one phone in the dark and typed into
#: another, and those four are where the mistakes are.
_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


async def generate_short_code(db: AsyncSession, venue_id: str, length: int = 6) -> str:
    """A code the door can type, unique among this venue's live passes.

    Only checked against passes that are still usable. A code from a pass that
    expired an hour ago can be handed out again without ambiguity — there is
    nothing left for it to collide with.
    """
    for _ in range(12):
        code = "".join(secrets.choice(_CODE_ALPHABET) for _ in range(length))
        clash = await db.execute(
            select(ExitPass).where(
                ExitPass.venue_id == venue_id,
                ExitPass.short_code == code,
                ExitPass.used_at.is_(None),
                ExitPass.expires_at > datetime.now(timezone.utc),
            )
        )
        if clash.scalar_one_or_none() is None:
            return code
    # Twelve collisions against live passes only is not bad luck, it is a venue
    # with an implausible number of unspent passes. Lengthening beats looping.
    return "".join(secrets.choice(_CODE_ALPHABET) for _ in range(length + 2))


async def get_exit_pass(db: AsyncSession, order_id: str, venue_id: str) -> ExitPass:
    result = await db.execute(
        select(ExitPass).where(ExitPass.order_id == order_id, ExitPass.venue_id == venue_id)
    )
    ep = result.scalar_one_or_none()
    if not ep:
        raise HTTPException(status_code=404, detail="Exit pass not found")
    return ep


def _naira(amount: float) -> str:
    return f"₦{amount:,.0f}" if amount == int(amount) else f"₦{amount:,.2f}"


async def _owed(db: AsyncSession, order: Order, *where) -> float:
    result = await db.execute(
        select(Order).where(
            Order.venue_id == order.venue_id,
            Order.status.not_in(["paid", "cancelled"]),
            *where,
        )
    )
    return round(sum(o.amount_due for o in result.scalars().all()), 2)


async def owed_by_guest(db: AsyncSession, order: Order) -> float:
    """What the guest holding this order's pass still owes on the same visit.

    A pass is issued per order, but it is a person who walks out. A round placed
    after the last one was paid is a separate order with nothing paid on it.
    Nor does it matter which phone ordered: everybody on the bill is one party.
    """
    return await _owed(
        db,
        order,
        or_(Order.bill_id == order.bill_id, Order.session_token == order.session_token),
    )


async def owed_by_others_at_table(db: AsyncSession, order: Order) -> float:
    """What anybody else at the table still owes tonight.

    Kept apart from the guest's own bill because it may truly be somebody
    else's: people who scanned and chose to pay separately, or another party at
    a shared table. The door can ask; the system cannot tell.
    """
    if order.table_id is None:
        return 0.0
    return await _owed(
        db,
        order,
        Order.table_id == order.table_id,
        Order.business_date == order.business_date,
        Order.bill_id != order.bill_id,
        Order.session_token != order.session_token,
    )


async def guest_exit_pass(db: AsyncSession, session_token: str) -> tuple[ExitPass, str] | None:
    """The pass to show a guest, and its status as the door would see it.

    A visit with several paid rounds has several passes. The one that works is
    the one worth showing; failing that, the newest. Their own comes first, so
    friends on one bill each have a pass and can leave at different times; a
    guest who ordered nothing is shown one of the bill's.
    """
    shared = select(BillGuest.bill_id).where(BillGuest.session_token == session_token)
    for whose in (Order.session_token == session_token, Order.bill_id.in_(shared)):
        result = await db.execute(
            select(ExitPass)
            .join(Order, ExitPass.order_id == Order.id)
            .where(whose)
            .options(selectinload(ExitPass.order))
            .order_by(ExitPass.created_at.desc())
        )
        passes = result.scalars().all()
        if passes:
            break
    if not passes:
        return None
    ep = next((p for p in passes if p.status == "valid"), passes[0])
    if ep.status != "used" and await owed_by_guest(db, ep.order) > 0:
        return ep, "unpaid"
    return ep, ep.status


async def list_expired_passes(db: AsyncSession, venue_id: str) -> list[dict]:
    """Tonight's paid guests who have no working pass and have not left."""
    result = await db.execute(
        select(ExitPass)
        .where(ExitPass.venue_id == venue_id, ExitPass.created_at >= business_day_start())
        .options(selectinload(ExitPass.order))
        .order_by(ExitPass.created_at.desc())
    )
    visits: dict[str, list[ExitPass]] = {}
    for ep in result.scalars().all():
        visits.setdefault(ep.order.session_token, []).append(ep)
    return [
        {
            "order_id": passes[0].order_id,
            "table_label": passes[0].order.table_label,
            "amount": passes[0].order.grand_total,
            "expired_at": passes[0].expires_at,
        }
        for passes in visits.values()
        if all(p.status == "expired" for p in passes)
    ]


async def renew_exit_pass(
    db: AsyncSession, order_id: str, renewed_by: str, venue_id: str
) -> ExitPass:
    """A fresh code for a guest who paid but did not leave in time.

    The old code stops working, so a renewal is never a second way out. A used
    pass is not renewed for the same reason.
    """
    result = await db.execute(
        select(ExitPass)
        .where(ExitPass.order_id == order_id, ExitPass.venue_id == venue_id)
        .options(selectinload(ExitPass.order))
        .with_for_update(of=ExitPass)
    )
    ep = result.scalar_one_or_none()
    if not ep:
        raise HTTPException(status_code=404, detail="Exit pass not found")
    if ep.status == "used":
        raise HTTPException(status_code=400, detail="This pass was already used at the door")
    owed = await owed_by_guest(db, ep.order)
    if owed > 0:
        raise HTTPException(
            status_code=400, detail=f"This guest still owes {_naira(owed)} for a later round"
        )
    if ep.status == "valid":
        return ep  # A double tap. The code on the guest's phone still works.

    venue = (await db.execute(select(Venue).where(Venue.id == venue_id))).scalar_one()
    session_token = ep.order.session_token
    ep.token = generate_exit_pass_token(order_id, venue_id)
    ep.short_code = await generate_short_code(db, venue_id)
    ep.expires_at = datetime.now(timezone.utc) + timedelta(minutes=venue.exit_pass_minutes)
    log_action(
        db,
        venue_id=venue_id,
        actor_id=renewed_by,
        action="exit_pass_renewed",
        entity_type="exit_pass",
        entity_id=ep.id,
        details={"order_id": order_id},
    )
    await db.commit()
    await db.refresh(ep)
    await manager.send_to_customer(session_token, "exit_pass_ready", {"order_id": order_id})
    return ep


async def scan_exit_pass(db: AsyncSession, token: str, scanned_by: str, venue_id: str) -> ScanResult:
    # Scanned or typed — the door should not have to care which. A short code is
    # matched case-insensitively because it is typed by a person.
    entered = (token or "").strip()
    result = await db.execute(
        select(ExitPass)
        .where(
            ExitPass.venue_id == venue_id,
            or_(
                ExitPass.token == entered,
                ExitPass.short_code == entered.upper(),
            ),
        )
        .options(selectinload(ExitPass.order))
    )
    ep = result.scalars().first()
    if not ep:
        return ScanResult(
            status="invalid", order_id="", message="Not recognised — check the code or scan again"
        )

    status = ep.status
    # Checked before expiry: a guest with a round to pay for needs the cashier
    # for that, and renewing the pass alone would only send them back again.
    owed = await owed_by_guest(db, ep.order) if status != "used" else 0.0
    if owed > 0:
        status = "unpaid"
    table_number = None
    if ep.order and ep.order.table_id:
        res = await db.execute(
            select(Order).where(Order.id == ep.order_id).options(selectinload(Order.table))
        )
        order = res.scalar_one_or_none()
        if order and order.table:
            table_number = order.table.label

    if status == "unpaid":
        # Not spent: the same pass works once the round is paid, if still in time.
        return ScanResult(
            status="unpaid",
            order_id=ep.order_id,
            table_number=table_number,
            message=f"{_naira(owed)} still to pay for a later round — return to cashier",
        )
    if status == "valid":
        others = await owed_by_others_at_table(db, ep.order)
        ep.used_at = datetime.now(timezone.utc)
        ep.scanned_by = scanned_by
        await db.commit()
        await manager.broadcast_security(
            venue_id,
            "pass_scan_result",
            {"token": token, "status": "used", "order_id": ep.order_id, "table_number": table_number},
        )
        await manager.broadcast_staff(
            venue_id,
            "exit_pass_used",
            {"order_id": ep.order_id, "table_number": table_number, "scanned_at": ep.used_at.isoformat()},
        )
        return ScanResult(
            status="valid",
            order_id=ep.order_id,
            table_number=table_number,
            message="Valid — customer may exit",
            warning=(
                f"Another bill at this table is unpaid ({_naira(others)}). "
                "Check who is staying to pay it."
                if others > 0
                else None
            ),
        )
    elif status == "used":
        return ScanResult(
            status="used",
            order_id=ep.order_id,
            table_number=table_number,
            message=f"Already scanned at {ep.used_at.astimezone(LAGOS).strftime('%H:%M')}",
        )
    else:
        return ScanResult(
            status="expired",
            order_id=ep.order_id,
            table_number=table_number,
            message="Pass has expired — return to cashier",
        )
