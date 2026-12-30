from datetime import datetime
from pydantic import BaseModel


class ExitPassResponse(BaseModel):
    id: str
    order_id: str
    token: str
    #: The six characters a guard can type. Nullable only for passes issued
    #: before short codes existed.
    short_code: str | None = None
    expires_at: datetime
    used_at: datetime | None
    status: str
    delivery_method: str
    created_at: datetime

    model_config = {"from_attributes": True}


class ScanResult(BaseModel):
    status: str
    order_id: str
    table_number: str | None = None
    message: str
    #: Something the door should know that is not a reason to stop this guest.
    warning: str | None = None


class ExpiredPass(BaseModel):
    """A paid guest whose pass ran out before they left."""
    order_id: str
    table_label: str | None
    amount: float
    expired_at: datetime
