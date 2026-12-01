"""
PostgreSQL ORM model for the WorkSpace `session_focus_metrics` table.

One row per study session (`sessions.id`). Stores ONLY aggregated,
non-identifying focus-monitoring metrics produced locally in the browser
(MediaPipe runs on-device; no camera frames are ever uploaded).

Persistence model:
- `status` = 'checkpoint'  -> periodic aggregate snapshot; session NOT finalized.
- `status` = 'final'       -> session completion confirmed; idempotent upsert.

Duration invariant (enforced at API + DB level):
    monitoring_duration_seconds =
        focused_duration_seconds + away_duration_seconds + unknown_duration_seconds

Focus score (reproducible from durations; NULL when no valid observations):
    focus_score = focused_duration_seconds /
                  (focused_duration_seconds + away_duration_seconds) * 100
  - unknown duration is EXCLUDED from the score
  - NULL when (focused + away) == 0   (no valid observations)
  - otherwise 0.0 .. 100.0
"""

from datetime import datetime
from typing import Optional

from sqlalchemy import BigInteger, Boolean, CheckConstraint, Float, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base

# Non-overlapping durations; allow small floating-point tolerance on sums.
_DURATION_SUM_TOLERANCE = "0.5"

FOCUS_METRICS_STATUS_CHECKPOINT = "checkpoint"
FOCUS_METRICS_STATUS_FINAL = "final"


class SessionFocusMetrics(Base):
    """Aggregated per-session focus-monitoring metrics."""

    __tablename__ = "session_focus_metrics"
    __table_args__ = (
        CheckConstraint(
            "focus_score IS NULL OR (focus_score >= 0 AND focus_score <= 95)",
            name="ck_session_focus_metrics_score_range",
        ),
        CheckConstraint(
            "monitoring_duration_seconds >= 0 AND "
            "focused_duration_seconds >= 0 AND "
            "away_duration_seconds >= 0 AND "
            "unknown_duration_seconds >= 0",
            name="ck_session_focus_metrics_durations_nonneg",
        ),
        CheckConstraint(
            "abs(monitoring_duration_seconds - "
            "(focused_duration_seconds + away_duration_seconds + unknown_duration_seconds)) "
            f"<= {_DURATION_SUM_TOLERANCE}",
            name="ck_session_focus_metrics_duration_consistent",
        ),
        CheckConstraint(
            "status IN ('checkpoint', 'final')",
            name="ck_session_focus_metrics_status",
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    # One focus-metrics record per study session; ownership is derived from
    # sessions.user_id (verified Clerk sub), never from a client-supplied id.
    session_id: Mapped[str] = mapped_column(
        ForeignKey("sessions.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
        index=True,
    )
    focus_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    monitoring_duration_seconds: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0, server_default="0"
    )
    focused_duration_seconds: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0, server_default="0"
    )
    away_duration_seconds: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0, server_default="0"
    )
    unknown_duration_seconds: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0, server_default="0"
    )
    status: Mapped[str] = mapped_column(
        String(16),
        nullable=False,
        default=FOCUS_METRICS_STATUS_CHECKPOINT,
        server_default=FOCUS_METRICS_STATUS_CHECKPOINT,
    )
    # Part 2: pure-camera score + browser distraction/enforcement metrics
    camera_focus_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    unique_distraction_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    enforcement_events: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    blocked_navigation_attempts: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    youtube_distraction_detections: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    successful_interventions: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    browser_penalty: Mapped[float] = mapped_column(Float, nullable=False, default=0.0, server_default="0")
    points_per_unique_distraction: Mapped[float] = mapped_column(Float, nullable=False, default=1.0, server_default="1.0")
    scoring_version: Mapped[str] = mapped_column(String(32), nullable=False, default="v2-cap95-browser", server_default="v2-cap95-browser")
    telemetry_available: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True, server_default="true")
    # Convenience mirror of status == 'final'; a partial checkpoint never marks final.
    is_finalized: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="false"
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )
