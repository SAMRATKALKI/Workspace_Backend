"""Authenticated profile/onboarding endpoints (Phase 5).

PostgreSQL-backed, verified-Clerk-identity-scoped APIs.
"""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_current_user
from app.core.database import get_db
from app.schemas.profile import ProfileOnboardingPayload
from app.services.profile_service import ProfileService

router = APIRouter(prefix="/profile", tags=["Profile"])


async def require_authenticated_clerk_user(
    claims: Optional[dict] = Depends(get_current_user),
) -> str:
    if not claims or not claims.get("sub"):
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return str(claims["sub"])


@router.get("/status")
async def get_profile_status(
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    data = await ProfileService.get_status(session, clerk_user_id=clerk_user_id)
    return {"success": True, "data": data}


@router.get("/me")
async def get_my_profile(
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    data = await ProfileService.get_me(session, clerk_user_id=clerk_user_id)
    return {"success": True, "data": data}


@router.put("/me")
async def save_my_profile(
    request: ProfileOnboardingPayload,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    payload = request.model_dump(exclude_unset=True)
    data = await ProfileService.save_profile(
        session,
        clerk_user_id=clerk_user_id,
        payload=payload,
        allow_partial=False,
        mode="save",
    )
    return {"success": True, "data": data}


@router.post("/sync-local")
async def sync_local_profile(
    request: ProfileOnboardingPayload,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    """Idempotent migration helper for existing local `ws_profile` data.

    Merges/saves local data only when backend profile is incomplete; never overwrites
    a complete backend profile and never wipes existing data with empty values.
    """
    payload = request.model_dump(exclude_unset=True)
    data = await ProfileService.save_profile(
        session,
        clerk_user_id=clerk_user_id,
        payload=payload,
        allow_partial=True,
        mode="sync",
    )
    return {"success": True, "data": data}
