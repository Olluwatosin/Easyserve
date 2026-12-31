"""Giving money back on a paid order."""
from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.menu_item import MenuItem
from app.models.order import Order
from app.models.payment import Payment
from app.models.refund import Refund
from app.schemas.payment import RefundCreate
from app.services import stock_service
from app.services.audit_service import log_action
from app.services.bill_service import notify_bill
from app.services.ws_manager import manager
from app.utils.venue_time import business_date


async def record_refund(db: AsyncSession, req: RefundCreate, owner_id: str, venue_id: str) -> Refund:
    """Record a refund the owner has made or is making by hand.

    The order stays paid and its total stays as charged; the refund sits beside
    it. A refunded line nobody has served yet is cancelled, so the bar does not
    make it, and its stock goes back. A served line is left alone: the drink is
    gone whether or not it was paid for.
    """
    result = await db.execute(
        select(Order)
        .where(Order.id == req.order_id, Order.venue_id == venue_id)
        .options(selectinload(Order.items))
        # Held so two refunds at once cannot both pass the check below.
        .with_for_update()
    )
    order = result.scalar_one_or_none()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")

    seen = await db.get(Refund, req.id)
    if seen is not None:
        if seen.order_id != order.id:
            raise HTTPException(status_code=409, detail="That refund id is already in use")
        return seen

    if order.status != "paid":
        raise HTTPException(
            status_code=400, detail="Only a paid order can be refunded. Cancel the item instead"
        )

    received = await db.execute(
        select(func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.order_id == order.id, Payment.status == "confirmed"
        )
    )
    left = round(float(received.scalar()) - float(order.amount_refunded or 0), 2)
    if req.amount > left:
        raise HTTPException(
            status_code=400,
            detail=f"Only ₦{left:,.2f} of this order can still be refunded",
        )

    items = {i.id: i for i in order.items}
    if any(item_id not in items for item_id in req.item_ids):
        raise HTTPException(status_code=404, detail="Item not found on this order")

    cancelled = []
    for item_id in dict.fromkeys(req.item_ids):
        item = items[item_id]
        if item.status in ("delivered", "cancelled"):
            continue
        item.status = "cancelled"
        cancelled.append(item)
        menu_item = await db.get(MenuItem, item.menu_item_id) if item.menu_item_id else None
        if menu_item is not None:
            await stock_service.restore_for_void(
                db, menu_item, item.quantity, order.id, owner_id
            )

    refund = Refund(
        id=req.id,
        order_id=order.id,
        venue_id=venue_id,
        amount=req.amount,
        method=req.method,
        reason=req.reason,
        recorded_by=owner_id,
        business_date=business_date(),
    )
    db.add(refund)
    order.amount_refunded = round(float(order.amount_refunded or 0) + req.amount, 2)
    log_action(
        db,
        venue_id=venue_id,
        actor_id=owner_id,
        action="refund_recorded",
        entity_type="order",
        entity_id=order.id,
        details={
            "amount": req.amount,
            "method": req.method,
            "reason": req.reason,
            "items": [items[i].name for i in dict.fromkeys(req.item_ids)],
        },
    )
    bill_id = order.bill_id
    changed = [(i.id, i.item_type) for i in cancelled]
    await db.commit()
    await db.refresh(refund)

    for item_id, item_type in changed:
        await manager.broadcast_staff(
            venue_id,
            "order_item_update",
            {"item_id": item_id, "order_id": req.order_id, "status": "cancelled", "item_type": item_type},
        )
    await manager.broadcast_staff(venue_id, "refund_recorded", {"order_id": req.order_id})
    await notify_bill(
        db, venue_id, bill_id, "refund_recorded", {"order_id": req.order_id, "amount": float(refund.amount)}
    )
    return refund
