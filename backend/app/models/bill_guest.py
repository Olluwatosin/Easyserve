from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class BillGuest(Base):
    """Which bill a phone is on.

    Kept apart from the orders because a guest can join a friend's bill, and
    pay it, without ordering anything themselves.
    """

    __tablename__ = "bill_guests"

    venue_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("venues.id", ondelete="CASCADE"), primary_key=True
    )
    session_token: Mapped[str] = mapped_column(String(255), primary_key=True)
    bill_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
