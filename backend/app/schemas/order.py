from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field


class OrderItemInput(BaseModel):
    menu_item_id: str
    # A negative quantity is a discount nobody approved: it takes money off the
    # bill and puts stock back on the shelf. Taking an item off is a void, which
    # is done by staff and leaves an audit row.
    quantity: int = Field(default=1, ge=1)
    notes: str | None = None


class PlaceOrderRequest(BaseModel):
    # Set by the client so a queued order replayed after a network drop is
    # recognised rather than duplicated.
    client_request_id: str | None = None
    items: list[OrderItemInput]
    session_token: str | None = None
    order_source: Literal["qr_scan", "whatsapp", "walk_in"] = "qr_scan"
    # Optional — enables repeat-guest recognition and WhatsApp receipts
    customer_phone: str | None = None


class StaffOrderRequest(BaseModel):
    """An order taken at the table by a member of staff.

    Plenty of guests will not scan — an older regular, a phone on 3%, a bottle
    table who expect to be waited on, or someone who simply does not want to.
    Before this, that guest could not be served through the system at all, which
    meant their round was on paper and outside every total the venue relies on.

    Addressed by table_id rather than the table's QR token: the attendant is
    standing at the table, not reading the sticker on it.
    """
    table_id: str
    items: list[OrderItemInput]
    #: Set by the client so a double-tap, or a retry after a dropped network,
    #: does not put the round on the bill twice.
    client_request_id: str | None = None
    customer_phone: str | None = None


class OrderItemResponse(BaseModel):
    id: str
    menu_item_id: str | None
    name: str
    price: float
    quantity: int
    item_type: str
    routed_to: str
    status: str
    notes: str | None
    accepted_at: datetime | None = None
    ready_at: datetime | None = None
    # How long this station said it would take, so the guest's countdown
    # needs no second request and no knowledge of venue settings.
    prep_minutes: int | None = None

    model_config = {"from_attributes": True}


class OrderResponse(BaseModel):
    id: str
    venue_id: str
    table_id: str | None
    table_label: str | None
    assigned_to: str | None
    session_token: str
    #: Orders with the same one are settled together.
    bill_id: str
    status: str
    order_source: str
    total_amount: float
    service_charge: float
    vat_amount: float
    grand_total: float
    #: Received online but short of the bill. What is left is `amount_due`.
    amount_received: float = 0
    amount_due: float
    amount_refunded: float = 0
    customer_phone: str | None
    #: How many people are on this bill. None means nobody has said — which is
    #: different from an empty table, and the reports keep them apart.
    covers: int | None = None
    items: list[OrderItemResponse]
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class GuestOrderResponse(OrderResponse):
    """An order as shown to somebody on its bill, who may not have placed it."""
    #: "you", "staff" for a round a member of staff took, or "guest".
    placed_by: Literal["you", "staff", "guest"]


class JoinBill(BaseModel):
    session_token: str = Field(min_length=8, max_length=255)
    bill_id: str = Field(max_length=36)


class ItemStatusUpdate(BaseModel):
    status: Literal["pending", "preparing", "ready", "delivered", "cancelled"]


class OrderServed(BaseModel):
    """The one order status set by hand. The rest follow from items and payment."""
    status: Literal["fully_served"]


class CoversUpdate(BaseModel):
    """How many guests are on this bill.

    Null clears it back to unknown, which is a real answer: an attendant who
    tapped the wrong number should be able to take it back rather than leave a
    figure that spend-per-head will quietly divide by.
    """
    covers: int | None


class OrderAssign(BaseModel):
    attendant_id: str
