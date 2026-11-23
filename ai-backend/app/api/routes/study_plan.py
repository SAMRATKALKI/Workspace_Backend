"""
Timetable / study plan endpoints (Phase F).

Approved minimal contract:
- Templates: create, list, retrieve, update, delete (authenticated owner only)
- Daily plans: create (optional from template), retrieve by date, update by id

All operations require verified Clerk identity (sub). Client user_id is never
trusted. Template edits never mutate existing daily plans.
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_current_user
from app.core.database import get_db
from app.schemas.study_plan import (
    DailyPlanCreateRequest,
    DailyPlanUpdateRequest,
    TemplateCreateRequest,
    TemplateUpdateRequest,
)
from app.services.study_plan_service import StudyPlanService
from app.services.user_service import UserService

router = APIRouter(prefix="/study-plans", tags=["Study Plans"])


async def require_authenticated_clerk_user(
    claims: Optional[dict] = Depends(get_current_user),
) -> str:
    """Require verified Clerk identity (sub)."""
    if not claims or not claims.get("sub"):
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return str(claims["sub"])


@router.post("/templates")
async def create_template(
    request: TemplateCreateRequest,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    cols = [c.model_dump() if hasattr(c, "model_dump") else c.dict() for c in request.columns]
    template = await StudyPlanService.create_template(
        session, user_id=user.id, name=request.name, columns=cols
    )
    return {"success": True, "data": {"template": template}}


@router.get("/templates")
async def list_templates(
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    templates = await StudyPlanService.list_templates(session, user_id=user.id)
    return {"success": True, "data": {"templates": templates}}


@router.get("/templates/{template_id}")
async def get_template(
    template_id: str,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid template_id")
    template = await StudyPlanService.get_template(session, user_id=user.id, template_id=tid)
    return {"success": True, "data": {"template": template}}


@router.patch("/templates/{template_id}")
async def update_template(
    template_id: str,
    request: TemplateUpdateRequest,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid template_id")
    cols = None
    if request.columns is not None:
        cols = [c.model_dump() if hasattr(c, "model_dump") else c.dict() for c in request.columns]
    template = await StudyPlanService.update_template(
        session, user_id=user.id, template_id=tid, name=request.name, columns=cols
    )
    return {"success": True, "data": {"template": template}}


@router.delete("/templates/{template_id}")
async def delete_template(
    template_id: str,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    try:
        tid = uuid.UUID(template_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid template_id")
    await StudyPlanService.delete_template(session, user_id=user.id, template_id=tid)
    return {"success": True, "data": {"deleted": True, "template_id": template_id}}


@router.post("/daily")
async def create_daily_plan(
    request: DailyPlanCreateRequest,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    template_uuid = None
    if request.template_id:
        try:
            template_uuid = uuid.UUID(request.template_id)
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid template_id")
    entries = [e.model_dump() if hasattr(e, "model_dump") else e.dict() for e in request.entries]
    plan = await StudyPlanService.create_daily_plan(
        session,
        user_id=user.id,
        plan_date=request.plan_date,
        template_id=template_uuid,
        entries=entries,
    )
    return {"success": True, "data": {"daily_plan": plan}}


@router.get("/daily")
async def get_daily_plan(
    date: date = Query(..., description="Plan date YYYY-MM-DD"),
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    plan = await StudyPlanService.get_daily_plan_by_date(
        session, user_id=user.id, plan_date=date
    )
    return {"success": True, "data": {"daily_plan": plan}}


@router.patch("/daily/{plan_id}")
async def update_daily_plan(
    plan_id: str,
    request: DailyPlanUpdateRequest,
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    try:
        pid = uuid.UUID(plan_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid plan_id")
    entries = None
    if request.entries is not None:
        entries = [e.model_dump() if hasattr(e, "model_dump") else e.dict() for e in request.entries]
    plan = await StudyPlanService.update_daily_plan(
        session, user_id=user.id, plan_id=pid, entries=entries
    )
    return {"success": True, "data": {"daily_plan": plan}}


@router.get("/timetable")
async def get_timetable_for_extension(
    clerk_user_id: str = Depends(require_authenticated_clerk_user),
    session: AsyncSession = Depends(get_db),
):
    """
    Timetable for the extension popup's session selector (Phase G).

    Returns the authenticated user's study blocks, break entries, and the
    next incomplete study block. Timetable ownership is scoped to the
    authenticated user; client-supplied user IDs are never trusted.
    """
    user = await UserService.get_or_create_internal_user(session, clerk_user_id)
    timetable = await StudyPlanService.get_timetable_for_extension(
        session, user_id=user.id
    )
    return {"success": True, "data": timetable}
