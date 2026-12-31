from datetime import datetime
from typing import Literal
from pydantic import BaseModel, Field, model_validator


# Methods where the cashier is asserting money arrived somewhere they cannot
# see. These require a reference the owner can reconcile against a statement.
UNVERIFIABLE_METHODS = {"transfer", "mobile_wallet"}


def _one_or_many(order_id: str | None, order_ids: list[str]) -> list[str]:
    """The orders a payment is for, however the client spelled it."""
    found = list(dict.fromkeys(order_ids or ([order_id] if order_id else [])))
    if not found:
        raise ValueError("Say which order this pays for")
    return found


class PaymentCreate(BaseModel):
    order_id: str | None = None
    #: Several orders on one bill, settled by one payment.
    order_ids: list[str] = Field(default=[], max_length=100)
    # NaN is not less than anything, so it would pass every amount check.
    amount: float = Field(allow_inf_nan=False)
    method: Literal["cash", "transfer", "pos", "card", "mobile_wallet"]
    is_split: bool = False
    split_data: dict | None = None
    # Bank narration or session ID shown by the guest. Required for transfers.
    transfer_reference: str | None = None

    @model_validator(mode="after")
    def _reference_required_for_transfers(self) -> "PaymentCreate":
        self.order_ids = _one_or_many(self.order_id, self.order_ids)
        if self.method in UNVERIFIABLE_METHODS:
            ref = (self.transfer_reference or "").strip()
            if len(ref) < 4:
                raise ValueError(
                    "Enter the transfer reference from the guest's payment alert"
                )
            self.transfer_reference = ref
        return self


class CashPaymentCreate(BaseModel):
    order_id: str | None = None
    order_ids: list[str] = Field(default=[], max_length=100)
    amount: float = Field(allow_inf_nan=False)
    cash_confirmed: bool  # cashier must physically tick this

    def model_post_init(self, __context):
        if not self.cash_confirmed:
            raise ValueError("Cash must be physically confirmed before recording")
        self.order_ids = _one_or_many(self.order_id, self.order_ids)


class InitiateGatewayPayment(BaseModel):
    order_id: str | None = None
    order_ids: list[str] = Field(default=[], max_length=100)
    email: str | None = None

    def model_post_init(self, __context):
        self.order_ids = _one_or_many(self.order_id, self.order_ids)


class RefundCreate(BaseModel):
    #: Made by the client once per refund, so sending it twice records it once.
    id: str = Field(min_length=8, max_length=36)
    order_id: str
    amount: float = Field(gt=0, allow_inf_nan=False)
    #: How the money went back. "card" is a reversal on the POS terminal and
    #: "online" one made in the payment provider's own dashboard.
    method: Literal["cash", "transfer", "card", "online"]
    reason: str = Field(max_length=200)
    #: The lines this is for. Any not served yet are cancelled.
    item_ids: list[str] = []

    @model_validator(mode="after")
    def _tidy(self) -> "RefundCreate":
        self.amount = round(self.amount, 2)
        if self.amount <= 0:
            raise ValueError("Enter an amount to refund")
        self.reason = self.reason.strip()
        if len(self.reason) < 3:
            raise ValueError("Say why the money is being returned")
        return self


class RefundResponse(BaseModel):
    id: str
    order_id: str
    amount: float
    method: str
    reason: str
    created_at: datetime

    model_config = {"from_attributes": True}


class PaymentResponse(BaseModel):
    id: str
    order_id: str
    venue_id: str
    amount: float
    method: str
    recorded_by: str | None
    is_split: bool
    split_data: dict | None
    status: str
    provider: str | None
    verification: str
    transfer_reference: str | None
    created_at: datetime

    model_config = {"from_attributes": True}
