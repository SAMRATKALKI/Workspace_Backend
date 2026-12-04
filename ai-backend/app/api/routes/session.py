"""
Session management endpoints.

This module handles session lifecycle operations including creating,
retrieving, updating, and listing study sessions.
"""

import logging
from datetime import date, datetime, timedelta, timezone as dt_timezone
from typing import Any, Dict, Optional, Tuple
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_current_user, get_optional_user, verify_clerk_token
from app.core.config import get_settings
from app.core.database import get_db
from app.models.requests import SessionEndRequest, SessionStartRequest
from app.models.responses import (
    DailyStudyTimeResponse,
    FocusSessionResponse,
    SessionEndResponse,
    SessionGetResponse,
    SessionStartResponse,
    UserSessionsResponse,
)
from app.services.session_service import SessionService

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/session", tags=["Sessions"])


async def resolve_session_caller(
    authorization: Optional[str] = Header(None),
) -> Tuple[Optional[Dict[str, Any]], bool]:
    """Resolve caller identity for session endpoints.

    Returns (claims, clerk_configured).
    - Valid token + Clerk configured -> (claims, True)
    - No token + Clerk configured -> (None, True)  (anonymous guest path)
    - Invalid/expired/malformed token + Clerk configured -> raises 401
    - No token + Clerk not configured -> (None, False)  (local/guest path)
    - Token presented + Clerk not configured -> raises 401 (never silently downgrade)
    """
    settings = get_settings()
    if not settings.clerk_jwks_url:
        if authorization:
            raise HTTPException(
                status_code=401,
                detail="Invalid or missing authentication token",
                headers={"WWW-Authenticate": "Bearer"},
            )
        return None, False

    if not authorization:
        return None, True

    claims = await verify_clerk_token(authorization)
    if claims is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return claims, True


def check_session_access(
    session_user_id: str,
    claims: Optional[Dict[str, Any]],
    clerk_configured: bool,
) -> None:
    """Enforce session ownership per Phase A contract.

    Delegates to the canonical implementation in SessionService so session
    routes and event recording share identical authorization semantics.
    """
    SessionService.check_session_access(session_user_id, claims, clerk_configured)


# Back-compat alias for existing in-module callers (Phase A/B).
_check_session_access = check_session_access


@router.post("/start", response_model=SessionStartResponse)
async def start_session(
    request: SessionStartRequest,
    caller=Depends(resolve_session_caller),
    session: AsyncSession = Depends(get_db),
):
    """
    Start a new study session.

    Authenticated callers: user_id is derived from the verified Clerk identity;
    any client-supplied user_id is ignored. Unauthenticated callers (no token)
    create a guest session (user_id="guest"). Invalid tokens are rejected.
    """
    claims, _clerk_configured = caller
    try:
        if claims and claims.get("sub"):
            user_id = claims["sub"]
        else:
            user_id = "guest"

        logger.debug(f"📝 Starting session for user {user_id}: {request.subject}")

        created = await SessionService.create_session(
            subject=request.subject,
            user_id=user_id,
            goal_minutes=request.goal_minutes,
            session=session,
            timetable_entry_id=request.timetable_entry_id,
        )

        return SessionStartResponse(success=True, data={"session": created})

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"⚠️ Invalid session start request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"❌ Failed to start session: {e}")
        raise HTTPException(status_code=500, detail="Failed to start session")


@router.get("/focus/current", response_model=FocusSessionResponse)
async def get_current_focus_session(
    caller=Depends(resolve_session_caller),
    db: AsyncSession = Depends(get_db),
):
    """
    Get current focus session information for the requesting user.

    Authenticated callers receive their own latest active session only.
    In local/dev mode with Clerk not configured, the guest identity is used.
    When Clerk is configured, anonymous callers must authenticate; this
    endpoint does not safely support cross-caller guest access.
    """
    claims, clerk_configured = caller
    try:
        if claims and claims.get("sub"):
            user_id = claims["sub"]
        elif clerk_configured:
            raise HTTPException(
                status_code=401,
                detail="Invalid or missing authentication token",
                headers={"WWW-Authenticate": "Bearer"},
            )
        else:
            # Local/development mode without Clerk configured: scope to guest.
            user_id = "guest"

        logger.debug("🔄 Retrieving current focus session for scoped user")

        active_sessions = await SessionService.get_active_sessions_for_user(
            user_id, session=db
        )

        if active_sessions:
            latest = active_sessions[0]  # repository returns newest first

            start_time = latest.start_time
            try:
                if start_time.endswith("Z"):
                    dt_start = datetime.fromisoformat(start_time[:-1])
                else:
                    dt_start = datetime.fromisoformat(start_time.replace("+00:00", ""))
                elapsed = (datetime.utcnow() - dt_start).total_seconds() / 60
            except Exception:
                elapsed = 0

            return FocusSessionResponse(
                success=True,
                session_active=True,
                session_id=latest.id,
                subject=latest.subject,
                timetable_entry_id=latest.timetable_entry_id,
                duration_minutes=latest.goal_minutes,
                session_start=start_time,
                elapsed_minutes=int(elapsed),
                target_minutes=latest.goal_minutes or 120,
                distractions_blocked=0,
                productivity_score=latest.average_focus,
            )

        return FocusSessionResponse(
            success=True,
            session_active=False,
            session_start=None,
            elapsed_minutes=0,
            target_minutes=120,
            distractions_blocked=0,
            productivity_score=0.0,
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to get current focus session: {e}")
        raise HTTPException(status_code=500, detail="Failed to retrieve focus session")


@router.get("/user/{user_id}", response_model=UserSessionsResponse)
async def get_user_sessions(
    user_id: str,
    caller=Depends(resolve_session_caller),
    db: AsyncSession = Depends(get_db),
):
    """Get all sessions for a user.

    Authenticated callers may only list their own sessions. Guest callers
    cannot enumerate the shared guest identity (rejected) to avoid exposing
    all guest sessions.
    """
    claims, clerk_configured = caller
    try:
        if claims is not None:
            caller_id = claims.get("sub")
            if user_id != caller_id:
                raise HTTPException(status_code=403, detail="Access denied")
        else:
            # No safe guest listing: session IDs are bearer credentials and
            # the guest identity is shared across unauthenticated callers.
            if clerk_configured:
                raise HTTPException(
                    status_code=401,
                    detail="Invalid or missing authentication token",
                    headers={"WWW-Authenticate": "Bearer"},
                )
            raise HTTPException(status_code=403, detail="Access denied")

        logger.debug(f"👤 Retrieving sessions for user: {user_id}")
        sessions = await SessionService.get_user_sessions(user_id, session=db)
        return UserSessionsResponse(success=True, data={"sessions": sessions})

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to get user sessions: {e}")
        raise HTTPException(status_code=500, detail="Failed to retrieve sessions")


@router.get("/analytics/daily-study-time", response_model=DailyStudyTimeResponse)
async def get_daily_study_time(
    from_date: Optional[date] = Query(None, alias="from"),
    to_date: Optional[date] = Query(None, alias="to"),
    timezone_name: str = Query("UTC", alias="timezone"),
    caller=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Daily actual study duration per calendar day (Consistency Over Time).

    Authenticated (Clerk); identity = ``claims.sub``; never client-supplied.
    ``from``/``to`` inclusive; default ``to-365d``..``today-in-tz``;
    ``timezone`` IANA (default ``UTC``; invalid -> 422). PostgreSQL aggregation
    of completed sessions (``end_time - start_time`` clamped >= 0;
    ``end_time > start_time``; whole duration on day of ``start_time`` in
    ``timezone``); ``generate_series`` zero-fill; contiguous ascending;
    deterministic ``completion_level`` 0..4; ``daily_target_minutes`` from
    ``study_goals`` when present. No fabricated data; strict user isolation.
    Registered before ``/{session_id}``.
    """
    claims = caller or {}
    clerk_sub = claims.get("sub")
    if not clerk_sub:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    try:
        tz = ZoneInfo(timezone_name)
    except Exception:
        raise HTTPException(status_code=422, detail=f"Invalid timezone: {timezone_name}")

    today_local = datetime.now(tz).date()
    to_resolved = to_date or today_local
    from_resolved = from_date or (to_resolved - timedelta(days=365))
    if to_resolved < from_resolved:
        raise HTTPException(status_code=422, detail="`to` must not be before `from`")

    try:
        data = await SessionService.get_daily_study_time(
            db,
            user_id=clerk_sub,
            from_date=from_resolved,
            to_date=to_resolved,
            timezone_name=timezone_name,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to retrieve daily study time: {e}")
        raise HTTPException(status_code=500, detail="Failed to retrieve daily study time")

    timestamp = datetime.now(dt_timezone.utc).isoformat().replace("+00:00", "Z")
    return DailyStudyTimeResponse(success=True, data=data, timestamp=timestamp)


@router.get("/{session_id}", response_model=SessionGetResponse)
async def get_session(
    session_id: str,
    caller=Depends(resolve_session_caller),
    db: AsyncSession = Depends(get_db),
):
    """Retrieve session by ID.

    Supports guest retrieval via the approved unguessable session-ID (bearer)
    contract and authenticated retrieval by verified Clerk identity. Invalid
    tokens are rejected; missing tokens follow the guest/anonymous path.
    """
    claims, clerk_configured = caller
    try:
        logger.debug(f"🔍 Retrieving session: {session_id}")
        session_data = await SessionService.get_session(session_id, session=db)
        if not session_data:
            raise HTTPException(status_code=404, detail="Session not found")

        _check_session_access(session_data.user_id, claims, clerk_configured)

        return SessionGetResponse(success=True, data={"session": session_data})

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to get session: {e}")
        raise HTTPException(status_code=500, detail="Failed to retrieve session")


@router.put("/{session_id}/end", response_model=SessionEndResponse)
async def end_session(
    session_id: str,
    request: SessionEndRequest,
    caller=Depends(resolve_session_caller),
    db: AsyncSession = Depends(get_db),
):
    """End a session and save results.

    Applies the same guest/authenticated ownership rules as GET.
    """
    claims, clerk_configured = caller
    try:
        logger.debug(f"📊 Ending session: {session_id}")

        existing = await SessionService.get_session(session_id, session=db)
        if not existing:
            raise HTTPException(status_code=404, detail="Session not found")

        _check_session_access(existing.user_id, claims, clerk_configured)

        updated = await SessionService.update_session(
            session_id=session_id,
            average_focus=request.average_focus,
            scores=request.scores,
            timeline=request.timeline,
            sites=request.sites,
            session=db,
        )

        return SessionEndResponse(success=True, data={"session": updated})

    except HTTPException:
        raise
    except ValueError as e:
        logger.warning(f"⚠️ Invalid session end request: {e}")
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        logger.error(f"❌ Failed to end session: {e}")
        raise HTTPException(status_code=500, detail="Failed to end session")


@router.get("/analytics/study-capacity-growth")
async def get_study_capacity_growth(
    timezone_name: str = Query("UTC", alias="timezone"),
    period: Optional[int] = Query(None, alias="period"),
    caller=Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Study Capacity Growth (real PostgreSQL; no fabricated data).

    FocusScore per day = AVG(session_focus_metrics.focus_score) (0..95; NULL excluded; NULL if none).
    StudyTime = actual completed duration. StudyTimeAttainment=min(100,minutes/target*100) (NULL if no target).
    PI = sqrt(FocusScore * StudyTimeAttainment) (NULL unless both). Periods 1/7/14/30; daily averages.
    Scoped to verified Clerk `claims.sub`. timezone IANA. NOTE: registered BEFORE /{session_id}? (path /session/analytics/...).
    """
    claims = caller or {}
    clerk_sub = claims.get("sub")
    if not clerk_sub:
        raise HTTPException(status_code=401, detail="Invalid or missing authentication token", headers={"WWW-Authenticate": "Bearer"})
    try:
        data = await SessionService.get_study_capacity_growth(
            db, user_id=str(clerk_sub), timezone_name=timezone_name, n_parts=4,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"❌ Failed to compute study capacity growth: {e}")
        raise HTTPException(status_code=500, detail="Failed to compute study capacity growth")
    return {"success": True, "data": data}
