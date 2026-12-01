"""Focus Monitoring endpoints.

Isolated subsystem. Does NOT create/complete study sessions; it only reads an
existing session and persists aggregated, on-device-computed focus metrics.

Camera frames are NEVER accepted. Only aggregated durations (seconds) arrive.

All endpoints require valid Clerk authentication; identity = verified `sub`.
Ownership is enforced against the existing session relationship
(`sessions.user_id == claims.sub`). No client-supplied user ID is trusted.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.auth import get_current_user
from app.core.database import get_db
from app.schemas.session_focus import (
    FocusMonitoringConsentResponse,
    FocusMonitoringConsentUpdate,
    SessionFocusMetricsFinalize,
    SessionFocusMetricsResponse,
    SessionFocusMetricsUpdate,
    SessionBrowserEvent,
)
from app.services.session_focus_service import SessionFocusService, serialize_metrics

router = APIRouter(tags=["Focus Monitoring"])


def _clerk_sub(claims: dict) -> str:
    sub = claims.get("sub") if claims else None
    if not isinstance(sub, str) or not sub.strip():
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return sub


# ── Focus metrics ────────────────────────────────────────────────────

@router.put(
    "/session/{session_id}/focus-metrics",
    response_model=SessionFocusMetricsResponse,
)
async def save_focus_checkpoint(
    session_id: str,
    payload: SessionFocusMetricsUpdate,
    claims: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Idempotently upsert a partial checkpoint (status stays 'checkpoint').

    Never marks the record final. Safe to repeat. Rejects invalid durations
    and duration-inconsistent payloads (422). Validates session ownership.
    """
    sub = _clerk_sub(claims)
    session = await SessionFocusService.get_owned_session(db, session_id=session_id, clerk_sub=sub)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    # Completed sessions cannot receive NEW checkpoint metrics accidentally;
    # use the idempotent finalize endpoint instead.
    if session.status == "completed":
        raise HTTPException(status_code=409, detail="Session already completed; use finalize")

    row = await SessionFocusService.save_checkpoint(
        db,
        session_id=session_id,
        focused_duration_seconds=payload.focused_duration_seconds,
        away_duration_seconds=payload.away_duration_seconds,
        unknown_duration_seconds=payload.unknown_duration_seconds,
    )
    return SessionFocusMetricsResponse(**serialize_metrics(row))


@router.post(
    "/session/{session_id}/focus-metrics/finalize",
    response_model=SessionFocusMetricsResponse,
)
async def finalize_focus_metrics(
    session_id: str,
    payload: SessionFocusMetricsFinalize,
    claims: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Finalize focus metrics (status 'final'). Idempotent; safe to repeat.

    Only called once the backend has confirmed session completion; repeated
    finalization does NOT create duplicate records (UNIQUE session_id + upsert).
    """
    sub = _clerk_sub(claims)
    session = await SessionFocusService.get_owned_session(db, session_id=session_id, clerk_sub=sub)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")

    row = await SessionFocusService.finalize(
        db,
        session_id=session_id,
        focused_duration_seconds=payload.focused_duration_seconds,
        away_duration_seconds=payload.away_duration_seconds,
        unknown_duration_seconds=payload.unknown_duration_seconds,
    )
    return SessionFocusMetricsResponse(**serialize_metrics(row))


@router.get(
    "/session/{session_id}/focus-metrics",
    response_model=SessionFocusMetricsResponse | None,
)
async def get_focus_metrics(
    session_id: str,
    claims: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Return the session's focus summary for verification, or null if none."""
    sub = _clerk_sub(claims)
    session = await SessionFocusService.get_owned_session(db, session_id=session_id, clerk_sub=sub)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")

    row = await SessionFocusService.get_metrics(db, session_id=session_id)
    if row is None:
        return None
    return SessionFocusMetricsResponse(**serialize_metrics(row))


# ── App-level Focus Monitoring consent ───────────────────────────────

@router.get("/profile/focus-monitoring", response_model=FocusMonitoringConsentResponse)
async def get_focus_monitoring_consent(
    claims: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Application-level consent state (NOT browser camera permission)."""
    sub = _clerk_sub(claims)
    data = await SessionFocusService.get_consent(db, clerk_sub=sub)
    return FocusMonitoringConsentResponse(
        consent=data["consent"], consent_at=data.get("consent_at")
    )


@router.put("/profile/focus-monitoring", response_model=FocusMonitoringConsentResponse)
async def set_focus_monitoring_consent(
    payload: FocusMonitoringConsentUpdate,
    claims: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """Grant (`consent=true`) or disable (`consent=false`) Focus Monitoring.

    Records app-level consent only; browser-level camera permission is
    controlled by the browser and verified separately in the browser.
    """
    sub = _clerk_sub(claims)
    data = await SessionFocusService.set_consent(db, clerk_sub=sub, consent=payload.consent)
    return FocusMonitoringConsentResponse(
        consent=data["consent"], consent_at=data.get("consent_at")
    )


# ── Browser distraction / enforcement event ingestion (Part 2) ──
# Additive; does NOT modify Layer 1/Layer 2 enforcement/classification.
# Reuses existing `session_events`. Clerk-authenticated; ownership from
# sessions.user_id == claims.sub; no client user ID trusted; completed
# sessions reject new events; idempotent (dedup_key ON CONFLICT DO NOTHING).
@router.post("/session/{session_id}/browser-event", status_code=200)
async def record_browser_event(
    session_id: str,
    payload: "SessionBrowserEvent",
    claims: dict = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    from app.models.db.session import Session as _Session  # noqa
    from sqlalchemy import select as _select
    sub = _clerk_sub(claims)

    # ownership + existence + completed check (same contract)
    session = await SessionFocusService.get_owned_session(db, session_id=session_id, clerk_sub=sub)
    if session is None:
        raise HTTPException(status_code=404, detail="Session not found")
    if session.status == "completed":
        raise HTTPException(status_code=409, detail="Session already completed; no new events")

    from app.services.session_service import SessionService

    dedup_key = payload.dedup_key or payload.incident_id or None
    incident_id = payload.incident_id or None

    try:
        await SessionService.record_event_validated(
            session_id=session_id,
            event_type=payload.event_type,
            content_type=payload.content_type,
            distraction_score=float(payload.distraction_score),
            claims=claims,
            clerk_configured=True,
            incident_id=incident_id,
            event_class=payload.event_class,
            dedup_key=dedup_key,
            reject_completed=True,
            session=db,
        )
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail="Failed to record event")

    # Recompute + persist deduped browser metrics on the existing session_focus_metrics row.
    try:
        existing = await SessionFocusService.get_metrics(db, session_id=session_id)
        if existing is not None:
            await SessionFocusService._recompute(
                db, session_id=session_id,
                focused=existing.focused_duration_seconds, away=existing.away_duration_seconds,
                unknown=existing.unknown_duration_seconds, status=existing.status,
            )
            await db.commit()
    except Exception:
        await db.rollback()  # telemetry persisted; scoring recompute non-blocking

    return {"success": True}
