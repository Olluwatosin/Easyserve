import uuid
from datetime import datetime, timedelta, timezone
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.models.order import Order
from app.config import settings
from app.models.payment import Payment
from app.models.table import Table
from app.utils.venue_time import business_date
from app.models.exit_pass import ExitPass
from app.models.venue import Venue
from app.schemas.payment import PaymentCreate, CashPaymentCreate
from app.services.audit_service import log_action
from app.services.bill_service import bill_of, notify_bill, release_settled
from app.services.ws_manager import manager
from app.utils.security import generate_exit_pass_token


async def _hold_orders(db: AsyncSession, venue_id: str, order_ids: list[str]) -> list[Order]:
    """The orders a payment is for, locked, oldest first."""
    # The table first, as when ordering or joining a bill: settling can move a
    # guest to a bill of their own, and a round they are adding must not be left
    # behind on the old one.
    await db.execute(
        select(Table.id)
        .where(
            Table.id.in_(
                select(Order.table_id).where(Order.id.in_(order_ids), Order.venue_id == venue_id)
            )
        )
        .order_by(Table.id)
        .with_for_update(key_share=True)
    )
    result = await db.execute(
        select(Order)
        .where(Order.id.in_(order_ids), Order.venue_id == venue_id)
        .options(selectinload(Order.table))
        # By id, so two payments for the same bill wait instead of deadlocking.
        .order_by(Order.id)
        # Held so an online payment landing now is counted before or after this
        # one, never missed by it.
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    orders = list(result.scalars().all())
    if len(orders) != len(order_ids):
        raise HTTPException(status_code=404, detail="Order not found")
    return sorted(orders, key=lambda o: o.created_at)


def _share_out(orders: list[Order], amount: float) -> list[float]:
    """Divide one payment between the orders it is for, oldest first.

    Worked in kobo, because these are compared for equality afterwards. Anything
    over the total goes on the last, so the rows always add up to what arrived.
    """
    left = round(amount * 100)
    shares = []
    for o in orders:
        share = min(left, round(o.amount_due * 100))
        shares.append(share)
        left -= share
    shares[-1] += left
    return [s / 100 for s in shares]


async def _tell_everyone_paid(
    db: AsyncSession, venue_id: str, was_on: str, orders: list[Order], passes: list[ExitPass], **extra
) -> None:
    now_on = orders[0].bill_id
    await notify_bill(
        db,
        venue_id,
        now_on,
        "payment_confirmed",
        {
            "order_id": orders[0].id,
            "exit_pass_token": passes[0].token,
            "expires_at": passes[0].expires_at.isoformat(),
        },
    )
    if was_on != now_on:
        # Whoever is still on it owes less than their screen says.
        await notify_bill(db, venue_id, was_on, "bill_updated", {})
    for order in orders:
        await manager.broadcast_staff(
            venue_id,
            "payment_recorded",
            {
                "order_id": order.id,
                "table_label": order.table.label if order.table else None,
                **extra,
            },
        )


async def _settle(db: AsyncSession, orders: list[Order]) -> list[ExitPass]:
    """Mark orders paid, with a pass for each, and let their guests off the bill."""
    for order in orders:
        order.status = "paid"
    await db.flush()
    passes = [await _create_exit_pass(db, order) for order in orders]
    await release_settled(db, orders[0].venue_id, orders[0].bill_id, orders)
    return passes


async def record_payment(db: AsyncSession, req: PaymentCreate, cashier_id: str, venue_id: str) -> tuple[Payment, ExitPass]:
    orders = await _hold_orders(db, venue_id, req.order_ids)
    if any(o.status == "paid" for o in orders):
        raise HTTPException(
            status_code=400,
            detail="Order already paid" if len(orders) == 1 else "Part of this bill has just been paid. Check it and try again",
        )
    if len({o.bill_id for o in orders}) > 1:
        raise HTTPException(status_code=400, detail="Those orders are on different bills")

    # Amount must cover the grand total incl. service charge and VAT. That holds
    # for a split bill too: recording a payment settles the whole order and lets
    # the table out, so `amount` is what everyone paid together and `split_data`
    # only says who paid what. Splits used to skip this, and N1 closed any bill.
    # Money already received online counts; only the rest is asked for.
    amount_due = round(sum(o.amount_due for o in orders), 2)
    if float(req.amount) < amount_due:
        raise HTTPException(
            status_code=400,
            detail=f"Amount {req.amount} is less than the amount due {amount_due}",
        )

    # A transfer the cashier typed in is the one payment nothing verifies —
    # the guest could show a doctored alert, or the staff member could route the
    # money to their own account. It is recorded and the guest is let out, since
    # blocking service on an unprovable claim is worse, but it is marked so the
    # owner reviews it. Cash is verified by the physical tick; gateway payments
    # by the provider webhook.
    verification = "cash" if req.method == "cash" else (
        "manual" if req.method in ("transfer", "mobile_wallet") else "cash"
    )

    batch_id = str(uuid.uuid4()) if len(orders) > 1 else None
    payments = []
    for order, share in zip(orders, _share_out(orders, float(req.amount))):
        payment = Payment(
            business_date=business_date(),
            id=str(uuid.uuid4()),
            order_id=order.id,
            venue_id=order.venue_id,
            amount=share,
            method=req.method,
            recorded_by=cashier_id,
            is_split=req.is_split,
            split_data=req.split_data,
            status="confirmed",
            verification=verification,
            transfer_reference=req.transfer_reference,
            batch_id=batch_id,
        )
        db.add(payment)
        payments.append(payment)
        log_action(
            db,
            venue_id=order.venue_id,
            actor_id=cashier_id,
            action="payment_recorded",
            entity_type="payment",
            entity_id=payment.id,
            details={
                "order_id": order.id,
                "amount": share,
                "method": req.method,
                "verification": verification,
                "reference": req.transfer_reference,
            },
        )

    was_on = orders[0].bill_id
    passes = await _settle(db, orders)
    await db.commit()
    for row in (*payments, *passes, *orders):
        await db.refresh(row)

    await _tell_everyone_paid(db, venue_id, was_on, orders, passes)
    return payments[0], passes[0]


async def initiate_gateway_payment(
    db: AsyncSession, session_token: str, order_ids: list[str], email: str | None = None
) -> dict:
    """Customer-initiated Paystack checkout for orders on their bill.

    Scoped by session_token (the customer's proof of ownership) — no staff
    auth involved. Creates pending Payments that the webhook confirms.
    """
    from app.services import paystack_service

    result = await db.execute(select(Order).where(Order.id.in_(order_ids)))
    orders = sorted(result.scalars().all(), key=lambda o: o.created_at)
    if len(orders) != len(order_ids) or len({(o.venue_id, o.bill_id) for o in orders}) != 1:
        raise HTTPException(status_code=404, detail="Order not found")
    venue_id, bill_id = orders[0].venue_id, orders[0].bill_id
    if await bill_of(db, venue_id, session_token) != bill_id:
        raise HTTPException(status_code=404, detail="Order not found")
    if any(o.status == "paid" for o in orders):
        raise HTTPException(
            status_code=400,
            detail="Order already paid" if len(orders) == 1 else "Part of this bill has just been paid. Check it and try again",
        )

    amount_due = round(sum(o.amount_due for o in orders), 2)
    if amount_due <= 0:
        raise HTTPException(status_code=400, detail="Nothing to pay on this order")

    reference = f"es_{uuid.uuid4().hex}"
    batch_id = str(uuid.uuid4()) if len(orders) > 1 else None
    for n, order in enumerate(orders):
        db.add(
            Payment(
                business_date=business_date(),
                id=str(uuid.uuid4()),
                order_id=order.id,
                venue_id=venue_id,
                amount=order.amount_due,
                method="transfer",
                recorded_by=None,
                status="pending",
                # Upgraded to "gateway" when the webhook confirms the money moved.
                verification="manual",
                provider="paystack",
                # Unique, so the first row carries it and the batch finds the rest.
                provider_ref=reference if n == 0 else None,
                batch_id=batch_id,
            )
        )
    await db.commit()

    # Back to this guest's own bill, where the exit pass appears once the
    # webhook lands. Trailing slash stripped so the URL cannot end up doubled.
    callback = f"{settings.FRONTEND_URL.rstrip('/')}/bill/{session_token}"

    authorization_url = await paystack_service.initialize_transaction(
        email=email or f"guest+{reference}@easyserve.ng",
        amount_kobo=int(round(amount_due * 100)),
        reference=reference,
        metadata={"order_id": order_ids[0], "orders": len(orders), "venue_id": venue_id},
        callback_url=callback,
    )
    return {"authorization_url": authorization_url, "reference": reference, "amount": amount_due}


async def confirm_gateway_payment(db: AsyncSession, reference: str, amount_kobo: int) -> None:
    """Webhook-driven confirmation. Idempotent; unknown references are ignored
    (return 200 so the provider stops retrying)."""
    result = await db.execute(select(Payment).where(Payment.provider_ref == reference))
    first = result.scalar_one_or_none()
    if not first or first.status == "confirmed":
        return

    async def rows() -> dict[str, Payment]:
        found = await db.execute(
            select(Payment)
            .where(Payment.batch_id == first.batch_id if first.batch_id else Payment.id == first.id)
            .execution_options(populate_existing=True)
        )
        return {p.order_id: p for p in found.scalars().all()}

    venue_id = first.venue_id
    orders = await _hold_orders(db, venue_id, list(await rows()))

    # Checked again now that the orders are held: the provider sends the same
    # notice more than once, and a payment must not be counted twice.
    payments = await rows()
    if any(p.status == "confirmed" for p in payments.values()):
        return

    received = amount_kobo / 100
    unpaid = [o for o in orders if o.status != "paid"]
    covered: list[Order] = []
    short: tuple[Order, float] | None = None
    # Paid some other way while the checkout was open: the money still arrived,
    # so it is recorded against the order it was for.
    for order, share in zip(unpaid or orders, _share_out(unpaid or orders, received)):
        due = order.amount_due
        full = order.status != "paid" and share >= due
        if share <= 0 and not full:
            continue  # Nothing left for this one. Its row stays pending.
        payment = payments[order.id]
        payment.status = "confirmed"
        payment.verification = "gateway"
        payment.amount = share
        if full:
            covered.append(order)
        elif order.status != "paid":
            # Short, e.g. a round was added while the checkout was open. It
            # comes off what is left, but the order stays open.
            short = (order, due)
            order.amount_received = round(float(order.amount_received or 0) + share, 2)
        log_action(
            db,
            venue_id=venue_id,
            actor_id=None,
            action="payment_underpaid" if short and short[0] is order else "payment_confirmed",
            entity_type="payment",
            entity_id=payment.id,
            details=(
                {"order_id": order.id, "paid_kobo": round(share * 100), "due": due}
                if short and short[0] is order
                else {"order_id": order.id, "amount": share, "provider": "paystack", "reference": reference}
            ),
        )

    was_on = orders[0].bill_id
    still_due = round(sum(o.amount_due for o in unpaid if o not in covered), 2)
    passes = await _settle(db, covered) if covered else []
    await db.commit()
    for row in (*passes, *orders):
        await db.refresh(row)

    if covered:
        await _tell_everyone_paid(db, venue_id, was_on, covered, passes, method="transfer")
    if still_due > 0:
        # Said out loud on both sides. The guest believes they have paid, and
        # the cashier is the one who has to ask them for the rest.
        table = orders[0].table
        notice = {
            "order_id": (short[0] if short else orders[0]).id,
            "table_label": table.label if table else None,
            "received": received,
            "amount_due": still_due,
        }
        await notify_bill(db, venue_id, was_on, "payment_short", notice)
        await manager.broadcast_staff(venue_id, "payment_short", notice)


async def record_cash_payment(db: AsyncSession, req: CashPaymentCreate, cashier_id: str, venue_id: str) -> tuple[Payment, ExitPass]:
    digital_req = PaymentCreate(
        order_ids=req.order_ids,
        amount=req.amount,
        method="cash",
    )
    return await record_payment(db, digital_req, cashier_id, venue_id)


async def _create_exit_pass(db: AsyncSession, order: Order) -> ExitPass:
    # Get venue exit_pass_minutes
    result = await db.execute(select(Venue).where(Venue.id == order.venue_id))
    venue = result.scalar_one_or_none()
    minutes = venue.exit_pass_minutes if venue else 10

    token = generate_exit_pass_token(order.id, order.venue_id)
    expires_at = datetime.now(timezone.utc) + timedelta(minutes=minutes)

    from app.services.exit_pass_service import generate_short_code

    exit_pass = ExitPass(
        id=str(uuid.uuid4()),
        order_id=order.id,
        venue_id=order.venue_id,
        token=token,
        # The typable half. The QR carries the token; the door types this when
        # the camera will not read a cracked screen at 2am.
        short_code=await generate_short_code(db, order.venue_id),
        expires_at=expires_at,
    )
    db.add(exit_pass)
    await db.flush()
    return exit_pass
