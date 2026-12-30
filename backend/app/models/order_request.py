from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class OrderRequest(Base):
    """One accepted attempt to order, and the order it ended up on.

    A second round joins the order already open, so an order can be the result
    of several requests and cannot remember them in a single column. The key is
    the client's own id for the attempt; being the primary key is what stops two
    copies of the same request, arriving together, from both being added.
    """

    __tablename__ = "order_requests"

    client_request_id: Mapped[str] = mapped_column(String(64), primary_key=True)
    order_id: Mapped[str] = mapped_column(
        String(36), ForeignKey("orders.id", ondelete="CASCADE"), nullable=False, index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
