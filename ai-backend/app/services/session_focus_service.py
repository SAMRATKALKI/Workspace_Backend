"""Service layer for per-session Focus Monitoring metrics + consent.

Ownership: derived ONLY from verified Clerk identity (claims.sub) and the
existing session relationship (sessions.user_id). Never trusts client-supplied
user IDs. No camera frames are accepted or stored.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.session import Session
from app.models.db.session_event import SessionEvent
from app.core.config import get_settings
from app.models.db.session_focus_metrics import (
    FOCUS_METRICS_STATUS_CHECKPOINT,
    FOCUS_METRICS_STATUS_FINAL,
    SessionFocusMetrics,
)
from app.models.db.user_profile import UserProfile
from app.repositories.session_focus_metrics_repository import SessionFocusMetricsRepository
from app.repositories.user_repository import UserProfileRepository, UserRepository


def _iso(dt: Optional[datetime]) -> Optional[str]:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def serialize_metrics(row: SessionFocusMetrics) -> dict[str, Any]:
    return {
        "id": row.id,
        "session_id": row.session_id,
        "focus_score": row.focus_score,
        "monitoring_duration_seconds": row.monitoring_duration_seconds,
        "focused_duration_seconds": row.focused_duration_seconds,
        "away_duration_seconds": row.away_duration_seconds,
        "unknown_duration_seconds": row.unknown_duration_seconds,
        "status": row.status,
        "is_finalized": row.is_finalized,
        "camera_focus_score": getattr(row, "camera_focus_score", None),
        "unique_distraction_attempts": getattr(row, "unique_distraction_attempts", 0),
        "enforcement_events": getattr(row, "enforcement_events", 0),
        "blocked_navigation_attempts": getattr(row, "blocked_navigation_attempts", 0),
        "youtube_distraction_detections": getattr(row, "youtube_distraction_detections", 0),
        "successful_interventions": getattr(row, "successful_interventions", 0),
        "browser_penalty": getattr(row, "browser_penalty", 0.0),
        "points_per_unique_distraction": getattr(row, "points_per_unique_distraction", 1.0),
        "scoring_version": getattr(row, "scoring_version", "v2-cap95-browser"),
        "telemetry_available": getattr(row, "telemetry_available", True),
        "created_at": _iso(row.created_at),
        "updated_at": _iso(row.updated_at),
    }


class SessionFocusService:
    """Focus-metrics persistence + camera-consent persistence."""

    # ── Session ownership ────────────────────────────────────────────
    @staticmethod
    async def get_owned_session(
        db: AsyncSession, *, session_id: str, clerk_sub: str
    ) -> Optional[Session]:
        result = await db.execute(select(Session).where(Session.id == session_id))
        session = result.scalar_one_or_none()
        if session is None:
            return None
        if session.user_id != clerk_sub:
            # Do not reveal existence to non-owners.
            return None
        return session

    # ── Focus metrics ────────────────────────────────────────────────
    @staticmethod
    async def save_checkpoint(
        db: AsyncSession,
        *,
        session_id: str,
        focused_duration_seconds: float,
        away_duration_seconds: float,
        unknown_duration_seconds: float,
    ) -> SessionFocusMetrics:
        row = await SessionFocusService._recompute(
            db, session_id=session_id,
            focused=focused_duration_seconds, away=away_duration_seconds, unknown=unknown_duration_seconds,
            status=FOCUS_METRICS_STATUS_CHECKPOINT,
        )
        await db.commit()
        await db.refresh(row)
        return row

    @staticmethod
    async def finalize(
        db: AsyncSession,
        *,
        session_id: str,
        focused_duration_seconds: float,
        away_duration_seconds: float,
        unknown_duration_seconds: float,
    ) -> SessionFocusMetrics:
        row = await SessionFocusService._recompute(
            db, session_id=session_id,
            focused=focused_duration_seconds, away=away_duration_seconds, unknown=unknown_duration_seconds,
            status=FOCUS_METRICS_STATUS_FINAL,
        )
        await db.commit()
        await db.refresh(row)
        return row

    @staticmethod
    async def _browser_metrics(db: AsyncSession, *, session_id: str) -> dict:
        """Deduped browser distraction/enforcement counts from existing session_events."""
        DISTRACTION_CLASSES = {"distraction_attempt", "blocked_navigation", "youtube_distraction"}
        try:
            rows = (await db.execute(select(SessionEvent).where(SessionEvent.session_id == session_id))).scalars().all()
        except Exception:
            return {"unique_distraction_attempts": 0, "enforcement_events": 0,
                    "blocked_navigation_attempts": 0, "youtube_distraction_detections": 0,
                    "successful_interventions": 0, "telemetry_available": False}

        def incident_key(ev):
            # one incident counted once; fall back to a canonical fingerprint
            if ev.incident_id:
                return ("incident", ev.incident_id)
            return ("fingerprint", ev.event_class or ev.type, (ev.content_type or ""), ev.timestamp.isoformat() if ev.timestamp else "")

        distraction_incidents = set()
        blocked_incidents = set()
        youtube_incidents = set()
        enforcement = 0
        successful = 0
        for ev in rows:
            cls = (ev.event_class or ev.type or "").lower()
            key = incident_key(ev)
            if cls in DISTRACTION_CLASSES or cls in ("distraction", "blocked_domain", "youtube_distraction", "blocked_navigation_attempt"):
                distraction_incidents.add(key)
            if cls in ("blocked_navigation", "blocked_navigation_attempt", "blocked_domain"):
                blocked_incidents.add(key)
            if cls in ("youtube_distraction", "youtube_distraction_detection"):
                youtube_incidents.add(key)
            if cls in ("enforcement", "enforcement_event", "enforcement_started", "enforcement_success", "enforcement_failed", "successful_intervention"):
                enforcement += 1
            if cls in ("successful_intervention", "enforcement_success"):
                successful += 1

        # blocked + youtube are subsets of unique distraction incidents; not added again
        return {
            "unique_distraction_attempts": len(distraction_incidents),
            "blocked_navigation_attempts": len(blocked_incidents),
            "youtube_distraction_detections": len(youtube_incidents),
            "enforcement_events": enforcement,
            "successful_interventions": successful,
            "telemetry_available": True,
        }

    @staticmethod
    async def _recompute(db: AsyncSession, *, session_id: str, focused: float, away: float, unknown: float, status: str) -> SessionFocusMetrics:
        settings = get_settings()
        points = float(getattr(settings, "focus_points_per_unique_distraction", 1.0) or 1.0)
        browser_metrics = await SessionFocusService._browser_metrics(db, session_id=session_id)
        row = await SessionFocusMetricsRepository.upsert(
            db, session_id=session_id,
            focused_duration_seconds=focused, away_duration_seconds=away, unknown_duration_seconds=unknown,
            status=status, browser_metrics=browser_metrics,
            points_per_unique_distraction=points,
            telemetry_available=bool(browser_metrics.get("telemetry_available", True)),
        )
        return row

    @staticmethod
    async def get_metrics(db: AsyncSession, *, session_id: str) -> Optional[SessionFocusMetrics]:
        return await SessionFocusMetricsRepository.get_by_session_id(db, session_id)

    # ── App-level Focus Monitoring consent (user_profiles) ───────────
    @staticmethod
    async def get_consent(db: AsyncSession, *, clerk_sub: str) -> dict[str, Any]:
        user = await UserRepository.get_or_create_by_clerk_user_id(db, clerk_sub)
        profile = await UserProfileRepository.get_by_user_id(db, user.id)
        await db.commit()
        consent = bool(profile.focus_monitoring_consent) if profile else False
        consent_at = _iso(profile.focus_monitoring_consent_at) if profile else None
        return {"consent": consent, "consent_at": consent_at}

    @staticmethod
    async def set_consent(db: AsyncSession, *, clerk_sub: str, consent: bool) -> dict[str, Any]:
        user = await UserRepository.get_or_create_by_clerk_user_id(db, clerk_sub)
        profile = await UserProfileRepository.get_by_user_id(db, user.id)
        now = datetime.now(timezone.utc)

        if profile is None:
            profile = UserProfile(user_id=user.id)
            db.add(profile)

        profile.focus_monitoring_consent = bool(consent)
        profile.focus_monitoring_consent_at = now
        await db.flush()
        await db.commit()
        return {"consent": bool(profile.focus_monitoring_consent), "consent_at": _iso(now)}
