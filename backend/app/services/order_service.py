import uuid
from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import selectinload

from app.models.order import Order
from app.models.order_item import OrderItem
from app.models.order_request import OrderRequest
from app.models.menu_item import MenuItem
from app.models.user import User
from app.models.venue import Venue
from app.utils.venue_time import business_date
from app.schemas.order import PlaceOrderRequest
from app.services.routing_service import determine_route, route_new_order
from app.services.promo_service import get_active_promos, apply_promo
from app.services import bill_service, stock_service


def apply_bill_charges(order: Order, venue: Venue) -> None:
    """Recompute service charge and VAT snapshots from the items subtotal.

    VAT applies to subtotal + service charge (standard Nigerian practice).
    Call whenever order.total_amount changes.
    """
    subtotal = float(order.total_amount)
    order.service_charge = round(subtotal * float(venue.service_charge_pct) / 100, 2)
    order.vat_amount = round((subtotal + float(order.service_charge)) * float(venue.vat_pct) / 100, 2)


async def _order_for_request(db: AsyncSession, client_request_id: str) -> Order | None:
    """The order this request already produced, if it has been here before."""
    result = await db.execute(
        select(Order)
        .where(
            or_(
                Order.id.in_(
                    select(OrderRequest.order_id).where(
                        OrderRequest.client_request_id == client_request_id
                    )
                ),
                # Orders placed before requests were recorded separately.
                Order.client_request_id == client_request_id,
            )
        )
        .options(selectinload(Order.items))
    )
    return result.scalars().first()


async def place_order(
    db: AsyncSession, qr_token: str, req: PlaceOrderRequest, taken_by_staff: bool = False
) -> Order:
    # A replayed offline order arrives with the key it was queued under. Return
    # what that key already produced rather than charging the guest twice.
    if req.client_request_id:
        existing = await _order_for_request(db, req.client_request_id)
        if existing is not None:
            return existing
        try:
            return await _place_new_order(db, qr_token, req, taken_by_staff)
        except IntegrityError:
            # Two copies of one request arrived together and the other was
            # first. Undo this one and answer with what that one produced.
            await db.rollback()
            existing = await _order_for_request(db, req.client_request_id)
            if existing is None:
                raise
            return existing
    return await _place_new_order(db, qr_token, req, taken_by_staff)


async def _place_new_order(
    db: AsyncSession, qr_token: str, req: PlaceOrderRequest, taken_by_staff: bool
) -> Order:
    # Held until this order is saved, so a friend joining the bill, or ordering
    # at the same moment, comes before or after it.
    table = await bill_service.lock_table(db, qr_token)
    if not table:
        raise HTTPException(status_code=404, detail="Table not found")

    venue_id = table.venue_id
    session_token = req.session_token or str(uuid.uuid4())

    venue_res = await db.execute(select(Venue).where(Venue.id == venue_id))
    venue = venue_res.scalar_one()

    # Resolve assigned attendant name for WS payload
    attendant_name = None
    if table.assigned_attendant_id:
        res = await db.execute(select(User).where(User.id == table.assigned_attendant_id))
        att = res.scalar_one_or_none()
        attendant_name = att.full_name if att else None

    # Get active promos
    promos = await get_active_promos(db, venue_id)

    # Build order items
    order_items = []
    stock_deductions: list[tuple[MenuItem, int]] = []
    total = 0.0
    # Every item in one query. This used to issue a SELECT per line, so a
    # ten-item round cost ten round trips — which on a pooled connection is the
    # slowest part of placing an order, at the moment a guest is watching.
    wanted = [inp.menu_item_id for inp in req.items]
    found = await db.execute(
        select(MenuItem).where(
            MenuItem.id.in_(wanted), MenuItem.venue_id == venue_id
        )
    )
    by_id = {m.id: m for m in found.scalars().all()}

    # The menu hides what has been taken off sale, but a guest's page may have
    # been open since before that happened. Refuse the round and name the items,
    # rather than drop them quietly or sell something the bar has run out of.
    off_sale = [
        by_id[i].name for i in dict.fromkeys(wanted) if i in by_id and not by_id[i].is_available
    ]
    if off_sale:
        several = len(off_sale) > 1
        raise HTTPException(
            status_code=409,
            detail=(
                f"{', '.join(off_sale)} {'are' if several else 'is'} not available right now. "
                f"Please remove {'them' if several else 'it'} and send the order again."
            ),
        )

    for inp in req.items:
        item = by_id.get(inp.menu_item_id)
        if not item:
            raise HTTPException(status_code=404, detail=f"Menu item {inp.menu_item_id} not found")
        effective_price = apply_promo(item, promos)
        route = determine_route(item.item_type)
        order_item = OrderItem(
            id=str(uuid.uuid4()),
            menu_item_id=item.id,
            name=item.name,
            price=effective_price,
            quantity=inp.quantity,
            item_type=item.item_type,
            routed_to=route,
            notes=inp.notes,
        )
        # increment order_count
        item.order_count += inp.quantity
        # Depletion is deferred until the order id exists (below); remember what
        # to take off the shelf.
        stock_deductions.append((item, inp.quantity))
        total += effective_price * inp.quantity
        order_items.append(order_item)

    bill_id = await bill_service.bill_for_new_order(db, table, session_token, taken_by_staff)

    # Check for an existing open order on this session (add-to-order)
    existing_order = None
    if req.session_token:
        res = await db.execute(
            select(Order).where(
                Order.session_token == session_token,
                Order.venue_id == venue_id,
                Order.table_id == table.id,
                Order.status.in_(["open", "partially_served"]),
            )
        )
        existing_order = res.scalars().first()

    if existing_order:
        for oi in order_items:
            oi.order_id = existing_order.id
            db.add(oi)
        if req.client_request_id:
            db.add(OrderRequest(client_request_id=req.client_request_id, order_id=existing_order.id))
        existing_order.total_amount = round(float(existing_order.total_amount) + total, 2)
        apply_bill_charges(existing_order, venue)
        if req.customer_phone and not existing_order.customer_phone:
            existing_order.customer_phone = req.customer_phone
        for menu_item, qty in stock_deductions:
            await stock_service.deplete_for_sale(db, menu_item, qty, existing_order.id)
        await db.commit()
        result = await db.execute(
            select(Order).where(Order.id == existing_order.id).options(selectinload(Order.items))
        )
        order = result.scalar_one()
    else:
        order = Order(
            id=str(uuid.uuid4()),
            venue_id=venue_id,
            table_id=table.id,
            assigned_to=table.assigned_attendant_id,
            session_token=session_token,
            bill_id=bill_id,
            order_source=req.order_source,
            business_date=business_date(),
            client_request_id=req.client_request_id,
            total_amount=round(total, 2),
            customer_phone=req.customer_phone,
        )
        apply_bill_charges(order, venue)
        db.add(order)
        await db.flush()
        if req.client_request_id:
            db.add(OrderRequest(client_request_id=req.client_request_id, order_id=order.id))

        for oi in order_items:
            oi.order_id = order.id
            db.add(oi)

        for menu_item, qty in stock_deductions:
            await stock_service.deplete_for_sale(db, menu_item, qty, order.id)

        await db.commit()
        result = await db.execute(
            select(Order).where(Order.id == order.id).options(selectinload(Order.items))
        )
        order = result.scalar_one()

    await route_new_order(venue_id, order, table.label, attendant_name)
    await bill_service.notify_bill(
        db, venue_id, order.bill_id, "bill_updated", {}, besides=session_token
    )
    return order


async def get_order_by_session(db: AsyncSession, session_token: str) -> Order:
    result = await db.execute(
        select(Order)
        .where(Order.session_token == session_token)
        .options(selectinload(Order.items))
        .order_by(Order.created_at.desc())
    )
    order = result.scalars().first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    return order
