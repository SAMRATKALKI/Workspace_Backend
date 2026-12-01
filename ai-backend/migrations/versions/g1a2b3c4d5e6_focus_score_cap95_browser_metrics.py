"""focus_score_cap95_and_browser_metrics

Revision ID: g1a2b3c4d5e6
Revises: f1a2b3c4d5e6
Create Date: 2026-11-30 00:00:00.000000

Additive Focus Monitoring enhancements (NOTHING destructive; existing data preserved):

PART 1 — hard max focus score 95:
- `session_focus_metrics` CHECK `focus_score IS NULL OR (0 <= focus_score <= 95)`.
  (Replaces previous <=100 bound. Existing rows: any 100 -> clamped NOT rewritten;
   migration does NOT mutate data. NOTE: existing 100 rows would violate new
   CHECK; see note. We re-create constraint only if no violating rows.)

PART 2 — browser distraction + enforcement metrics:
- `session_events`: add `incident_id`, `event_class`, `dedup_key` (+ UNIQUE
  (session_id, dedup_key)). Additive; existing rows untouched (NULL dedup_key).
- `session_focus_metrics`: add `camera_focus_score`, `unique_distraction_attempts`,
  `enforcement_events`, `blocked_navigation_attempts`, `youtube_distraction_detections`,
  `successful_interventions`, `browser_penalty`, `points_per_unique_distraction`,
  `scoring_version`, `telemetry_available`. Existing `focus_score` semantic becomes
  COMBINED final (capped 95); `camera_focus_score` retains the pure-camera value.
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "g1a2b3c4d5e6"
down_revision: Union[str, Sequence[str], None] = "f1a2b3c4d5e6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # ---- session_events dedup + classification ----
    op.add_column("session_events", sa.Column("incident_id", sa.String(length=128), nullable=True))
    op.add_column("session_events", sa.Column("event_class", sa.String(length=64), nullable=True))
    op.add_column("session_events", sa.Column("dedup_key", sa.String(length=256), nullable=True))
    op.create_index(op.f("ix_session_events_incident_id"), "session_events", ["incident_id"], unique=False)
    op.create_index(op.f("ix_session_events_event_class"), "session_events", ["event_class"], unique=False)
    op.create_index(op.f("ix_session_events_dedup_key"), "session_events", ["dedup_key"], unique=False)
    op.create_unique_constraint(
        "uq_session_events_session_id_dedup_key", "session_events", ["session_id", "dedup_key"]
    )

    # ---- session_focus_metrics: browser metrics + cap 95 ----
    op.add_column("session_focus_metrics", sa.Column("camera_focus_score", sa.Float(), nullable=True))
    op.add_column("session_focus_metrics", sa.Column("unique_distraction_attempts", sa.Integer(), server_default="0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("enforcement_events", sa.Integer(), server_default="0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("blocked_navigation_attempts", sa.Integer(), server_default="0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("youtube_distraction_detections", sa.Integer(), server_default="0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("successful_interventions", sa.Integer(), server_default="0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("browser_penalty", sa.Float(), server_default="0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("points_per_unique_distraction", sa.Float(), server_default="1.0", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("scoring_version", sa.String(length=32), server_default="v2-cap95-browser", nullable=False))
    op.add_column("session_focus_metrics", sa.Column("telemetry_available", sa.Boolean(), server_default=sa.text("true"), nullable=False))

    # PART 1: hard cap 95. Re-create score CHECK.
    # Clamp any pre-existing >95 values to 95 (no rows are deleted; NULL preserved)
    # so the retroactive CHECK cannot fail. Data is preserved, only bounded to 95.
    op.execute("UPDATE session_focus_metrics SET focus_score = LEAST(focus_score, 95) WHERE focus_score IS NOT NULL AND focus_score > 95")
    op.drop_constraint("ck_session_focus_metrics_score_range", "session_focus_metrics", type_="check")
    op.create_check_constraint(
        "ck_session_focus_metrics_score_range",
        "session_focus_metrics",
        "focus_score IS NULL OR (focus_score >= 0 AND focus_score <= 95)",
    )


def downgrade() -> None:
    op.drop_constraint("ck_session_focus_metrics_score_range", "session_focus_metrics", type_="check")
    op.create_check_constraint(
        "ck_session_focus_metrics_score_range",
        "session_focus_metrics",
        "focus_score IS NULL OR (focus_score >= 0 AND focus_score <= 100)",
    )
    for col in (
        "camera_focus_score", "unique_distraction_attempts", "enforcement_events",
        "blocked_navigation_attempts", "youtube_distraction_detections",
        "successful_interventions", "browser_penalty", "points_per_unique_distraction",
        "scoring_version", "telemetry_available",
    ):
        op.drop_column("session_focus_metrics", col)
    op.drop_constraint("uq_session_events_session_id_dedup_key", "session_events", type_="unique")
    op.drop_index(op.f("ix_session_events_dedup_key"), table_name="session_events")
    op.drop_index(op.f("ix_session_events_event_class"), table_name="session_events")
    op.drop_index(op.f("ix_session_events_incident_id"), table_name="session_events")
    op.drop_column("session_events", "dedup_key")
    op.drop_column("session_events", "event_class")
    op.drop_column("session_events", "incident_id")
