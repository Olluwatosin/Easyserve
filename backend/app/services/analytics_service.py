import json
from datetime import date, datetime, timezone, timedelta
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, func, and_

from app.models.audit_log import AuditLog
from app.models.order import Order
from app.models.order_item import OrderItem
from app.models.payment import Payment
from app.models.refund import Refund
from app.models.alert import Alert
from app.models.feedback import Feedback
from app.models.menu_item import MenuItem
from app.models.table import Table
from app.models.exit_pass import ExitPass
from app.models.user import User

# Re-exported so existing callers and tests keep working. The definitions live
# in utils/venue_time so promos and analytics cannot drift into disagreeing
# about when a night starts.
from app.utils.venue_time import (  # noqa: E402
    VENUE_TZ_NAME,
    BUSINESS_DAY_START_HOUR,
    LAGOS,
    business_date,
    business_day_start,
)


async def _revenue(db: AsyncSession, venue_id: str, night: date) -> float:
    """Money taken on a night, less money given back on it."""
    taken = await db.execute(
        select(func.coalesce(func.sum(Payment.amount), 0)).where(
            Payment.venue_id == venue_id,
            # A checkout somebody opened and abandoned is not money taken.
            Payment.status == "confirmed",
            Payment.business_date == night,
        )
    )
    returned = await db.execute(
        select(func.coalesce(func.sum(Refund.amount), 0)).where(
            Refund.venue_id == venue_id, Refund.business_date == night
        )
    )
    return round(float(taken.scalar()) - float(returned.scalar()), 2)


async def get_summary(db: AsyncSession, venue_id: str) -> dict:
    # The night as it was stamped on each row, not recomputed from a constant.
    # A venue's rollover hour is a setting; recomputing would let changing it
    # rewrite figures that were already read and acted on.
    tonight = business_date()

    today_revenue = await _revenue(db, venue_id, tonight)

    active = await db.execute(
        select(func.count(Order.id))
        .where(Order.venue_id == venue_id, Order.status.in_(["open", "partially_served", "fully_served"]))
    )
    active_orders = int(active.scalar())

    served = await db.execute(
        select(func.count(func.distinct(Order.table_id)))
        .where(Order.venue_id == venue_id, Order.business_date == tonight, Order.status == "paid")
    )
    tables_served = int(served.scalar())

    pending = await db.execute(
        select(func.count(Alert.id))
        .where(Alert.venue_id == venue_id, Alert.status == "pending")
    )
    pending_alerts = int(pending.scalar())

    return {
        "today_revenue": today_revenue,
        "active_orders": active_orders,
        "tables_served_today": tables_served,
        "pending_alerts": pending_alerts,
    }


async def get_tonight_summary(db: AsyncSession, venue_id: str) -> dict:
    tonight = business_date()

    today_revenue = await _revenue(db, venue_id, tonight)

    total_orders_res = await db.execute(
        select(func.count(Order.id))
        .where(Order.venue_id == venue_id, Order.business_date == tonight)
    )
    total_orders = int(total_orders_res.scalar())

    paid_res = await db.execute(
        select(func.count(Order.id))
        .where(Order.venue_id == venue_id, Order.business_date == tonight, Order.status == "paid")
    )
    paid_orders = int(paid_res.scalar())

    tables_res = await db.execute(
        select(func.count(func.distinct(Order.table_id)))
        .where(Order.venue_id == venue_id, Order.business_date == tonight, Order.status == "paid")
    )
    tables_served = int(tables_res.scalar())

    top_res = await db.execute(
        select(
            OrderItem.name,
            OrderItem.item_type,
            func.sum(OrderItem.quantity).label("qty"),
            func.sum(OrderItem.price * OrderItem.quantity).label("rev"),
        )
        .join(Order, Order.id == OrderItem.order_id)
        .where(
            Order.venue_id == venue_id,
            Order.business_date == tonight,
            # Cancelled lines stay on the order for the record, but nobody bought them.
            OrderItem.status != "cancelled",
        )
        .group_by(OrderItem.name, OrderItem.item_type)
        .order_by(func.sum(OrderItem.price * OrderItem.quantity).desc())
        .limit(5)
    )
    top_items = [
        {"name": r.name, "item_type": r.item_type, "qty": int(r.qty), "revenue": float(r.rev)}
        for r in top_res.all()
    ]

    return {
        "today_revenue": today_revenue,
        "total_orders": total_orders,
        "paid_orders": paid_orders,
        "tables_served": tables_served,
        "avg_order_value": round(today_revenue / paid_orders, 2) if paid_orders > 0 else 0.0,
        "top_items": top_items,
    }


async def get_peak_hours(db: AsyncSession, venue_id: str) -> list[dict]:
    """Orders by hour of the venue's own clock, over the last 7 days.

    Extracted in local time, not UTC. Lagos is an hour ahead, so a UTC hour
    would report the busiest moment of a Nigerian venue an hour before it
    happened — and an owner reading "we peak at 10pm" would staff for the wrong
    hour. Same class of mistake as promo windows evaluated in UTC.
    """
    seven_days_ago = datetime.now(timezone.utc) - timedelta(days=7)
    local_hour = func.extract(
        "hour", func.timezone(VENUE_TZ_NAME, Order.created_at)
    )
    result = await db.execute(
        select(local_hour.label("hour"), func.count(Order.id).label("cnt"))
        .where(Order.venue_id == venue_id, Order.created_at >= seven_days_ago)
        .group_by(local_hour)
        .order_by(local_hour)
    )
    return [{"hour": int(r.hour), "order_count": r.cnt} for r in result.all()]


async def get_top_items(db: AsyncSession, venue_id: str) -> list[dict]:
    result = await db.execute(
        select(
            OrderItem.menu_item_id,
            OrderItem.name,
            OrderItem.item_type,
            func.sum(OrderItem.quantity).label("total_qty"),
            func.sum(OrderItem.price * OrderItem.quantity).label("total_rev"),
        )
        .join(Order, Order.id == OrderItem.order_id)
        .where(Order.venue_id == venue_id, OrderItem.status != "cancelled")
        .group_by(OrderItem.menu_item_id, OrderItem.name, OrderItem.item_type)
        .order_by(func.sum(OrderItem.price * OrderItem.quantity).desc())
        .limit(20)
    )
    return [
        {"item_id": str(r.menu_item_id), "name": r.name, "item_type": r.item_type,
         "order_count": int(r.total_qty), "revenue": float(r.total_rev)}
        for r in result.all()
    ]


async def get_slow_tables(db: AsyncSession, venue_id: str) -> list[dict]:
    cutoff = datetime.now(timezone.utc) - timedelta(minutes=45)
    now = datetime.now(timezone.utc)

    # Single query: latest non-paid order per table, filtered to stale ones
    latest_subq = (
        select(
            Order.table_id,
            func.max(Order.updated_at).label("last_updated"),
        )
        .where(
            Order.venue_id == venue_id,
            Order.status.notin_(["paid", "cancelled"]),
        )
        .group_by(Order.table_id)
        .subquery()
    )

    result = await db.execute(
        select(Table.id, Table.label, Table.zone, latest_subq.c.last_updated)
        .join(latest_subq, latest_subq.c.table_id == Table.id)
        .where(
            Table.venue_id == venue_id,
            Table.is_active == True,
            latest_subq.c.last_updated < cutoff,
        )
    )

    return [
        {
            "table_id": row.id,
            "label": row.label,
            "zone": row.zone,
            "avg_minutes": int((now - row.last_updated).total_seconds() / 60),
        }
        for row in result.all()
    ]


async def get_staff_scores(db: AsyncSession, venue_id: str) -> list[dict]:
    # Single query: count delivered items per attendant
    result = await db.execute(
        select(
            User.id,
            User.full_name,
            func.count(OrderItem.id).label("delivered_count"),
        )
        .outerjoin(Order, Order.assigned_to == User.id)
        .outerjoin(
            OrderItem,
            and_(OrderItem.order_id == Order.id, OrderItem.status == "delivered"),
        )
        .where(User.venue_id == venue_id, User.role == "attendant", User.is_active == True)
        .group_by(User.id, User.full_name)
        .order_by(func.count(OrderItem.id).desc())
    )
    return [
        {
            "staff_id": row.id,
            "full_name": row.full_name,
            "orders_handled": int(row.delivered_count),
            "avg_minutes": 0.0,
        }
        for row in result.all()
    ]


async def get_feedback_summary(db: AsyncSession, venue_id: str) -> dict:
    result = await db.execute(
        select(func.avg(Feedback.rating), func.count(Feedback.id))
        .where(Feedback.venue_id == venue_id)
    )
    row = result.first()
    avg_rating = float(row[0]) if row and row[0] else 0.0
    total = int(row[1]) if row and row[1] else 0
    return {"avg_rating": round(avg_rating, 2), "total_responses": total}


async def get_inventory_alerts(db: AsyncSession, venue_id: str) -> list[dict]:
    """Items at or below their reorder level.

    Previously this compared lifetime order_count against the threshold, which
    is not a stock level — it only ever grew, so every popular item eventually
    "ran low" and stayed there. Now that items carry a real quantity, the alert
    means what its name says.
    """
    result = await db.execute(
        select(MenuItem)
        .where(
            MenuItem.venue_id == venue_id,
            MenuItem.stock_quantity.isnot(None),
            MenuItem.stock_quantity <= MenuItem.stock_threshold,
            MenuItem.is_available == True,
        )
        .order_by(MenuItem.stock_quantity)
    )
    return [
        {"item_id": i.id, "name": i.name, "item_type": i.item_type,
         "stock_quantity": i.stock_quantity, "stock_threshold": i.stock_threshold,
         "is_out": (i.stock_quantity or 0) == 0}
        for i in result.scalars().all()
    ]


async def get_shift_report(db: AsyncSession, venue_id: str) -> dict:
    """Tonight's money trail: per-cashier totals by method + every void.

    This is the anti-theft report — expected cash per cashier vs what was
    recorded, and who cancelled what.
    """
    tonight = business_date()
    # The audit log has no stamp of its own, so voids are still read from the
    # window. It is a list of actions, not money, and nothing is settled on it.
    today_start = business_day_start()

    # Per-cashier, per-method confirmed payments
    pay_res = await db.execute(
        select(
            Payment.recorded_by,
            User.full_name,
            Payment.method,
            # One payment can settle several orders.
            func.count(func.distinct(func.coalesce(Payment.batch_id, Payment.id))).label("cnt"),
            func.sum(Payment.amount).label("total"),
        )
        .outerjoin(User, User.id == Payment.recorded_by)
        .where(
            Payment.venue_id == venue_id,
            Payment.status == "confirmed",
            Payment.business_date == tonight,
        )
        .group_by(Payment.recorded_by, User.full_name, Payment.method)
        .order_by(User.full_name)
    )
    by_cashier: dict[str, dict] = {}
    for row in pay_res.all():
        key = row.recorded_by or "online"
        entry = by_cashier.setdefault(
            key,
            {"cashier_id": row.recorded_by, "cashier_name": row.full_name or "Online (auto-confirmed)", "methods": {}, "total": 0.0, "count": 0},
        )
        entry["methods"][row.method] = {"count": int(row.cnt), "total": float(row.total)}
        entry["total"] = round(entry["total"] + float(row.total), 2)
        entry["count"] += int(row.cnt)

    # Voids tonight, with who did them
    void_res = await db.execute(
        select(AuditLog, User.full_name)
        .outerjoin(User, User.id == AuditLog.actor_id)
        .where(
            AuditLog.venue_id == venue_id,
            AuditLog.action == "item_voided",
            AuditLog.created_at >= today_start,
        )
        .order_by(AuditLog.created_at.desc())
    )
    voids = []
    voided_value = 0.0
    for log, actor_name in void_res.all():
        d = json.loads(log.details) if log.details else {}
        voided_value = round(voided_value + float(d.get("line_total", 0)), 2)
        voids.append({
            "at": log.created_at.isoformat(),
            "by": actor_name or "Unknown",
            "item_name": d.get("item_name"),
            "quantity": d.get("quantity"),
            "line_total": d.get("line_total"),
            "order_id": d.get("order_id"),
        })

    # Transfers a cashier asserted with nothing verifying them. This is the
    # review queue: each one should match a credit on the venue's statement.
    unver_res = await db.execute(
        select(Payment, User.full_name, Order, Table.label)
        .outerjoin(User, User.id == Payment.recorded_by)
        .outerjoin(Order, Order.id == Payment.order_id)
        .outerjoin(Table, Table.id == Order.table_id)
        .where(
            Payment.venue_id == venue_id,
            Payment.status == "confirmed",
            Payment.verification == "manual",
            Payment.business_date == tonight,
        )
        .order_by(Payment.created_at.desc())
    )
    unverified = []
    by_batch: dict[str, dict] = {}
    unverified_value = 0.0
    for pay, cashier_name, _order, table_label in unver_res.all():
        unverified_value = round(unverified_value + float(pay.amount), 2)
        # One transfer that paid for several orders is one line on the bank
        # statement, so it is one line here.
        if pay.batch_id in by_batch:
            row = by_batch[pay.batch_id]
            row["amount"] = round(row["amount"] + float(pay.amount), 2)
            continue
        unverified.append({
            "payment_id": pay.id,
            "order_id": pay.order_id,
            "at": pay.created_at.isoformat(),
            "by": cashier_name or "Unknown",
            "table_label": table_label,
            "method": pay.method,
            "amount": float(pay.amount),
            "reference": pay.transfer_reference,
        })
        if pay.batch_id:
            by_batch[pay.batch_id] = unverified[-1]

    # Money that went back out tonight. Listed rather than taken off a cashier's
    # figure: they did take it, and the owner is who returned it.
    ref_res = await db.execute(
        select(Refund, User.full_name, Table.label)
        .outerjoin(User, User.id == Refund.recorded_by)
        .outerjoin(Order, Order.id == Refund.order_id)
        .outerjoin(Table, Table.id == Order.table_id)
        .where(Refund.venue_id == venue_id, Refund.business_date == tonight)
        .order_by(Refund.created_at.desc())
    )
    refunds = [
        {
            "id": r.id,
            "order_id": r.order_id,
            "at": r.created_at.isoformat(),
            "by": name or "Unknown",
            "table_label": label,
            "method": r.method,
            "amount": float(r.amount),
            "reason": r.reason,
        }
        for r, name, label in ref_res.all()
    ]
    refunded_value = round(sum(r["amount"] for r in refunds), 2)

    return {
        "cashiers": list(by_cashier.values()),
        "refunds": refunds,
        "refunded_value": refunded_value,
        "voids": voids,
        "voided_value": voided_value,
        "unverified_transfers": unverified,
        "unverified_count": len(unverified),
        "unverified_value": unverified_value,
        "grand_total": round(sum(c["total"] for c in by_cashier.values()) - refunded_value, 2),
    }


async def get_repeat_guests(db: AsyncSession, venue_id: str) -> list[dict]:
    """Guests recognised by phone number — visits and lifetime spend."""
    result = await db.execute(
        select(
            Order.customer_phone,
            func.count(func.distinct(Order.session_token)).label("visits"),
            func.count(Order.id).label("orders"),
            func.sum(Order.total_amount + Order.service_charge + Order.vat_amount).label("spend"),
            func.max(Order.created_at).label("last_seen"),
        )
        .where(
            Order.venue_id == venue_id,
            Order.customer_phone.isnot(None),
            Order.status == "paid",
        )
        .group_by(Order.customer_phone)
        .having(func.count(func.distinct(Order.session_token)) >= 2)
        .order_by(func.count(func.distinct(Order.session_token)).desc())
        .limit(50)
    )
    return [
        {
            "phone": r.customer_phone,
            "visits": int(r.visits),
            "orders": int(r.orders),
            "total_spend": float(r.spend or 0),
            "last_seen": r.last_seen.isoformat(),
        }
        for r in result.all()
    ]


async def get_exit_pass_log(db: AsyncSession, venue_id: str) -> list[dict]:
    # Exit passes are not stamped: they live for one night, are never reported
    # on afterwards, and nothing is reconciled against them.
    today_start = business_day_start()
    result = await db.execute(
        select(ExitPass, Order, Table)
        .join(Order, Order.id == ExitPass.order_id)
        .outerjoin(Table, Table.id == Order.table_id)
        .where(ExitPass.venue_id == venue_id, ExitPass.created_at >= today_start)
        .order_by(ExitPass.created_at.desc())
    )
    rows = []
    for ep, order, table in result.all():
        rows.append({
            "order_id": ep.order_id,
            "table_label": table.label if table else None,
            "status": ep.status,
            "created_at": ep.created_at.isoformat(),
            "used_at": ep.used_at.isoformat() if ep.used_at else None,
        })
    return rows
