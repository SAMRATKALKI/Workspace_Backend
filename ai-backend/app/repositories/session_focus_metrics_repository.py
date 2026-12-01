"""PostgreSQL repository for `session_focus_metrics`.

Idempotent upserts keyed by `session_id` (UNIQUE). PostgreSQL is the system
of record. Ownership is enforced by callers (session.user_id == verified
Clerk sub); nothing client-supplied is trusted for identity.
"""

from __future__ import annotations

from typing import Optional

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.session_focus_metrics import (
    FOCUS_METRICS_STATUS_CHECKPOINT,
    FOCUS_METRICS_STATUS_FINAL,
    SessionFocusMetrics,
)


MAX_FOCUS_SCORE = 95.0
MIN_FOCUS_SCORE = 0.0


def _camera_score(focused: float, away: float) -> Optional[float]:
    """camera_score = focused/(focused+away)*100; unknown excluded; NULL if no valid time."""
    valid = focused + away
    if valid <= 0.0:
        return None
    value = (focused / valid) * 100.0
    if value < MIN_FOCUS_SCORE:
        value = MIN_FOCUS_SCORE
    return value


def _score(focused: float, away: float, browser_penalty: float = 0.0) -> Optional[float]:
    """FINAL focus score (authoritative, reproducible).

    raw = camera_score - browser_penalty
    final = min(MAX_FOCUS_SCORE=95, max(0, raw))
    NULL when camera_score is NULL (no valid camera time) -- missing camera
    data is NOT converted to zero even if browser distractions exist.
    unknown duration excluded; browser penalty counted ONCE per unique incident.
    """
    camera = _camera_score(focused, away)
    if camera is None:
        return None
    value = camera - max(0.0, float(browser_penalty or 0.0))
    if value < MIN_FOCUS_SCORE:
        value = MIN_FOCUS_SCORE
    if value > MAX_FOCUS_SCORE:
        value = MAX_FOCUS_SCORE
    return value


class SessionFocusMetricsRepository:
    """Repository for `session_focus_metrics`."""

    @staticmethod
    async def get_by_session_id(db: AsyncSession, session_id: str) -> Optional[SessionFocusMetrics]:
        result = await db.execute(
            select(SessionFocusMetrics).where(SessionFocusMetrics.session_id == session_id)
        )
        return result.scalar_one_or_none()

    @staticmethod
    async def upsert(
        db: AsyncSession,
        *,
        session_id: str,
        focused_duration_seconds: float,
        away_duration_seconds: float,
        unknown_duration_seconds: float,
        status: str = FOCUS_METRICS_STATUS_CHECKPOINT,
        browser_metrics: Optional[dict] = None,
        points_per_unique_distraction: float = 1.0,
        telemetry_available: bool = True,
    ) -> SessionFocusMetrics:
        """Insert or update the single row for `session_id`.

        - monitoring_duration_seconds = focused + away + unknown (non-overlapping).
        - focus_score recomputed from durations; NULL when no valid observations.
        - A 'checkpoint' upsert NEVER downgrades a 'final' row
          (finalized sessions stay final; duplicate checkpoints are safe no-ops).
        - A 'final' upsert is idempotent (repeated finalization converges).
        """
        focused = max(0.0, float(focused_duration_seconds))
        away = max(0.0, float(away_duration_seconds))
        unknown = max(0.0, float(unknown_duration_seconds))
        monitoring = focused + away + unknown
        bm = browser_metrics or {}
        unique_distractions = int(bm.get("unique_distraction_attempts", 0) or 0)
        browser_penalty = max(0.0, float(points_per_unique_distraction)) * unique_distractions
        camera_score = _camera_score(focused, away)
        score = _score(focused, away, browser_penalty)
        is_final = status == FOCUS_METRICS_STATUS_FINAL
        norm_status = FOCUS_METRICS_STATUS_FINAL if is_final else FOCUS_METRICS_STATUS_CHECKPOINT

        insert_stmt = pg_insert(SessionFocusMetrics).values(
            session_id=session_id,
            focus_score=score,
            camera_focus_score=camera_score,
            monitoring_duration_seconds=monitoring,
            focused_duration_seconds=focused,
            away_duration_seconds=away,
            unknown_duration_seconds=unknown,
            status=norm_status,
            is_finalized=is_final,
            unique_distraction_attempts=unique_distractions,
            enforcement_events=int(bm.get("enforcement_events", 0) or 0),
            blocked_navigation_attempts=int(bm.get("blocked_navigation_attempts", 0) or 0),
            youtube_distraction_detections=int(bm.get("youtube_distraction_detections", 0) or 0),
            successful_interventions=int(bm.get("successful_interventions", 0) or 0),
            browser_penalty=browser_penalty,
            points_per_unique_distraction=max(0.0, float(points_per_unique_distraction)),
            telemetry_available=bool(telemetry_available),
        )

        if is_final:
            # Finalization always converges to 'final'; safe to repeat.
            stmt = insert_stmt.on_conflict_do_update(
                index_elements=[SessionFocusMetrics.session_id],
                set_={
                    "focus_score": score,
                    "camera_focus_score": camera_score,
                    "monitoring_duration_seconds": monitoring,
                    "focused_duration_seconds": focused,
                    "away_duration_seconds": away,
                    "unknown_duration_seconds": unknown,
                    "status": norm_status,
                    "is_finalized": True,
                    "unique_distraction_attempts": unique_distractions,
                    "enforcement_events": int(bm.get("enforcement_events", 0) or 0),
                    "blocked_navigation_attempts": int(bm.get("blocked_navigation_attempts", 0) or 0),
                    "youtube_distraction_detections": int(bm.get("youtube_distraction_detections", 0) or 0),
                    "successful_interventions": int(bm.get("successful_interventions", 0) or 0),
                    "browser_penalty": browser_penalty,
                    "points_per_unique_distraction": max(0.0, float(points_per_unique_distraction)),
                    "telemetry_available": bool(telemetry_available),
                    "updated_at": func.now(),
                },
            )
        else:
            # Checkpoint upsert; never overwrite a finalized row.
            stmt = insert_stmt.on_conflict_do_update(
                index_elements=[SessionFocusMetrics.session_id],
                set_={
                    "focus_score": score,
                    "camera_focus_score": camera_score,
                    "monitoring_duration_seconds": monitoring,
                    "focused_duration_seconds": focused,
                    "away_duration_seconds": away,
                    "unknown_duration_seconds": unknown,
                    "unique_distraction_attempts": unique_distractions,
                    "enforcement_events": int(bm.get("enforcement_events", 0) or 0),
                    "blocked_navigation_attempts": int(bm.get("blocked_navigation_attempts", 0) or 0),
                    "youtube_distraction_detections": int(bm.get("youtube_distraction_detections", 0) or 0),
                    "successful_interventions": int(bm.get("successful_interventions", 0) or 0),
                    "browser_penalty": browser_penalty,
                    "points_per_unique_distraction": max(0.0, float(points_per_unique_distraction)),
                    "telemetry_available": bool(telemetry_available),
                    "updated_at": func.now(),
                },
                where=SessionFocusMetrics.status != FOCUS_METRICS_STATUS_FINAL,
            )

        await db.execute(stmt)
        await db.flush()
        row = await SessionFocusMetricsRepository.get_by_session_id(db, session_id)
        assert row is not None  # just inserted/updated
        return row
