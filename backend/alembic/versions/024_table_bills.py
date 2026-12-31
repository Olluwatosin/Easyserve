"""One bill for a table, however many phones ordered.

`orders.bill_id` groups the orders that are settled together. `bill_guests`
says which bill each phone is on, including a phone that joined and has not
ordered yet.

Existing orders are grouped the way they already behaved: one bill per phone
per venue. The id is a hash and not the session token itself, because a bill id
is shown to anybody who scans the table and the token is what opens a bill.

The database default is there for the old version of the API, which keeps taking
orders for a moment after this runs and does not know about the column.

`payments.batch_id` ties together the rows of one payment that settled several
orders, so one transfer reads as one transfer.

Revision ID: 024
Revises: 023
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "024"
down_revision: Union[str, None] = "023"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("orders", sa.Column("bill_id", sa.String(36), nullable=True))
    op.execute("UPDATE orders SET bill_id = md5(venue_id || ':' || session_token)")
    op.alter_column(
        "orders", "bill_id", nullable=False, server_default=sa.text("gen_random_uuid()::text")
    )
    op.create_index("ix_orders_bill_id", "orders", ["bill_id"])

    op.create_table(
        "bill_guests",
        sa.Column("venue_id", sa.String(36), sa.ForeignKey("venues.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("session_token", sa.String(255), primary_key=True),
        sa.Column("bill_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_bill_guests_bill_id", "bill_guests", ["bill_id"])
    op.execute(
        "INSERT INTO bill_guests (venue_id, session_token, bill_id) "
        "SELECT DISTINCT venue_id, session_token, bill_id FROM orders"
    )

    op.add_column("payments", sa.Column("batch_id", sa.String(36), nullable=True))
    op.create_index("ix_payments_batch_id", "payments", ["batch_id"])


def downgrade() -> None:
    op.drop_column("payments", "batch_id")
    op.drop_table("bill_guests")
    op.drop_column("orders", "bill_id")
