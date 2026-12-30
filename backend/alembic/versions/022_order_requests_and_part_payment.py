"""Remember every order request, and money received short of a bill.

`order_requests` holds the client's id for each accepted round. The id used to
live only on the order, which has room for one, so a second round joining an
open order lost its id and a phone resending it was charged for it twice.

`orders.amount_received` is money that arrived online but did not cover the
bill, usually because a round was added while the payment page was open.

Both are additions with defaults, so the version already running keeps working
while this is applied.

Revision ID: 022
Revises: 021
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "022"
down_revision: Union[str, None] = "021"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "order_requests",
        sa.Column("client_request_id", sa.String(64), primary_key=True),
        sa.Column(
            "order_id",
            sa.String(36),
            sa.ForeignKey("orders.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
    )
    op.create_index("ix_order_requests_order_id", "order_requests", ["order_id"])
    op.add_column(
        "orders",
        sa.Column("amount_received", sa.Numeric(12, 2), server_default="0", nullable=False),
    )


def downgrade() -> None:
    op.drop_column("orders", "amount_received")
    op.drop_index("ix_order_requests_order_id", table_name="order_requests")
    op.drop_table("order_requests")
