import uuid
from datetime import date, datetime

from sqlalchemy import Integer, Date, DateTime, ForeignKey, Numeric, String, func, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class Order(Base):
    __tablename__ = "orders"

    id: Mapped[str] = mapped_column(
        String(36), primary_key=True, default=lambda: str(uuid.uuid4())
    )
    venue_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("venues.id", ondelete="CASCADE"), nullable=False
    )
    table_id: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("tables.id", ondelete="SET NULL"), nullable=True
    )
    assigned_to: Mapped[str | None] = mapped_column(
        String(36), ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    session_token: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    # The orders settled together. Several phones at a table can be on one bill:
    # see bill_service.
    bill_id: Mapped[str] = mapped_column(
        String(36),
        default=lambda: str(uuid.uuid4()),
        server_default=text("gen_random_uuid()::text"),
        nullable=False,
        index=True,
    )
    # Client-generated id for the attempt, not the order. A phone that queued
    # an order offline may replay it several times before it hears back; every
    # replay carries the same key so the second one returns the first order
    # instead of creating a duplicate the guest gets charged for.
    client_request_id: Mapped[str | None] = mapped_column(
        String(64), nullable=True, unique=True, index=True
    )
    status: Mapped[str] = mapped_column(String(20), default="open", nullable=False)
    order_source: Mapped[str] = mapped_column(String(20), default="qr_scan", nullable=False)
    # Which night this belongs to, decided when the row is written rather than
    # recomputed later. A venue's rollover hour is about to become a setting,
    # and query-time arithmetic would let changing it rewrite every past report.
    business_date: Mapped[date] = mapped_column(Date, nullable=False)
    # How many people were actually at the table. Capacity is the furniture;
    # this is the party. Null means nobody asked — not a table of none, which
    # would drag every spend-per-head figure downwards.
    covers: Mapped[int | None] = mapped_column(Integer, nullable=True)
    total_amount: Mapped[float] = mapped_column(Numeric(12, 2), default=0, nullable=False)
    customer_phone: Mapped[str | None] = mapped_column(String(20), nullable=True, index=True)
    # Snapshots computed from the venue's percentages when the order changes,
    # so later settings edits never alter an existing bill.
    service_charge: Mapped[float] = mapped_column(Numeric(12, 2), default=0, nullable=False)
    vat_amount: Mapped[float] = mapped_column(Numeric(12, 2), default=0, nullable=False)
    # Money that arrived online but did not cover the bill, usually because a
    # round was added while the payment page was open. The order stays unpaid
    # and only the rest is asked for. Zero on every ordinary order.
    amount_received: Mapped[float] = mapped_column(
        Numeric(12, 2), default=0, server_default="0", nullable=False
    )
    # Given back after payment. The total stays as charged and this sits beside
    # it, so what was sold and what was returned can both be read.
    amount_refunded: Mapped[float] = mapped_column(
        Numeric(12, 2), default=0, server_default="0", nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    @property
    def table_label(self) -> str | None:
        return self.table.label if self.table is not None else None

    @property
    def grand_total(self) -> float:
        return round(float(self.total_amount) + float(self.service_charge) + float(self.vat_amount), 2)

    @property
    def amount_due(self) -> float:
        """What is still to be collected, which is what a payment must cover."""
        return max(0.0, round(self.grand_total - float(self.amount_received or 0), 2))

    venue = relationship("Venue", back_populates="orders")
    table = relationship("Table", back_populates="orders", lazy="selectin")
    assigned_attendant = relationship("User", foreign_keys=[assigned_to])
    items = relationship("OrderItem", back_populates="order", cascade="all, delete-orphan")
    payment = relationship("Payment", back_populates="order", uselist=False)
    exit_pass = relationship("ExitPass", back_populates="order", uselist=False)
    alerts = relationship("Alert", back_populates="order")
    feedback = relationship("Feedback", back_populates="order", uselist=False)
