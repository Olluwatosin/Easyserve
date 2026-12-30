from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import require_roles
from app.models.user import User
from app.schemas.exit_pass import ExitPassResponse, ExpiredPass, ScanResult
from app.services.exit_pass_service import (
    get_exit_pass,
    list_expired_passes,
    renew_exit_pass,
    scan_exit_pass,
)

router = APIRouter(prefix="/exit-pass", tags=["exit-pass"])


# Declared before /{order_id}, which would otherwise read "expired" as an id.
@router.get("/expired", response_model=list[ExpiredPass])
async def expired_passes(
    current_user: User = Depends(require_roles("owner", "cashier")),
    db: AsyncSession = Depends(get_db),
):
    return await list_expired_passes(db, current_user.venue_id)


@router.post("/{order_id}/renew", response_model=ExitPassResponse)
async def renew_pass(
    order_id: str,
    current_user: User = Depends(require_roles("owner", "cashier")),
    db: AsyncSession = Depends(get_db),
):
    return await renew_exit_pass(db, order_id, current_user.id, current_user.venue_id)


@router.get("/{order_id}", response_model=ExitPassResponse)
async def get_pass(
    order_id: str,
    current_user: User = Depends(require_roles("owner", "cashier")),
    db: AsyncSession = Depends(get_db),
):
    ep = await get_exit_pass(db, order_id, current_user.venue_id)
    return {
        "id": ep.id,
        "order_id": ep.order_id,
        "token": ep.token,
        "short_code": ep.short_code,
        "expires_at": ep.expires_at,
        "used_at": ep.used_at,
        "status": ep.status,
        "delivery_method": ep.delivery_method,
        "created_at": ep.created_at,
    }


@router.post("/scan/{token}", response_model=ScanResult)
async def scan_pass(
    token: str,
    current_user: User = Depends(require_roles("owner", "security")),
    db: AsyncSession = Depends(get_db),
):
    return await scan_exit_pass(db, token, current_user.id, current_user.venue_id)
