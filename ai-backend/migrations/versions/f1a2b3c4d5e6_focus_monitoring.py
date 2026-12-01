"""focus_monitoring

Revision ID: f1a2b3c4d5e6
Revises: e7f8a9b0c1d2
Create Date: 2026-11-29 00:00:00.000000

Additive Focus Monitoring schema (isolated subsystem):

- `session_focus_metrics`: one row per existing study session
  (`sessions.id`, UNIQUE `session_id`, FK ON DELETE CASCADE). Stores ONLY
  aggregated, on-device-computed focus metrics; no camera frames.
  Nullable `focus_score`; NULL when no valid (focused+away) observations.
  Non-overlapping durations; monitoring == focused + away + unknown.
  `status` checkpoint|final + `is_finalized`.
- `user_profiles.focus_monitoring_consent` (BOOLEAN NOT NULL DEFAULT FALSE):
  application-level Focus Monitoring consent. Distinct from browser-level
  camera permission and from current camera stream availability.
- `user_profiles.focus_monitoring_consent_at` (TIMESTAMPTZ NULL).

No existing tables/columns are altered destructively; existing data untouched.
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "f1a2b3c4d5e6"
down_revision: Union[str, Sequence[str], None] = "e7f8a9b0c1d2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_DURATION_SUM_TOLERANCE = "0.5"


def upgrade() -> None:
    op.create_table(
        "session_focus_metrics",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("session_id", sa.String(), nullable=False),
        sa.Column("focus_score", sa.Float(), nullable=True),
        sa.Column("monitoring_duration_seconds", sa.Float(), server_default="0", nullable=False),
        sa.Column("focused_duration_seconds", sa.Float(), server_default="0", nullable=False),
        sa.Column("away_duration_seconds", sa.Float(), server_default="0", nullable=False),
        sa.Column("unknown_duration_seconds", sa.Float(), server_default="0", nullable=False),
        sa.Column("status", sa.String(length=16), server_default="checkpoint", nullable=False),
        sa.Column("is_finalized", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column("created_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", postgresql.TIMESTAMP(timezone=True), server_default=sa.text("now()"), nullable=False),
        sa.ForeignKeyConstraint(["session_id"], ["sessions.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("session_id", name="uq_session_focus_metrics_session_id"),
        sa.CheckConstraint(
            "focus_score IS NULL OR (focus_score >= 0 AND focus_score <= 100)",
            name="ck_session_focus_metrics_score_range",
        ),
        sa.CheckConstraint(
            "monitoring_duration_seconds >= 0 AND focused_duration_seconds >= 0 AND "
            "away_duration_seconds >= 0 AND unknown_duration_seconds >= 0",
            name="ck_session_focus_metrics_durations_nonneg",
        ),
        sa.CheckConstraint(
            "abs(monitoring_duration_seconds - "
            "(focused_duration_seconds + away_duration_seconds + unknown_duration_seconds)) "
            f"<= {_DURATION_SUM_TOLERANCE}",
            name="ck_session_focus_metrics_duration_consistent",
        ),
        sa.CheckConstraint(
            "status IN ('checkpoint', 'final')",
            name="ck_session_focus_metrics_status",
        ),
    )
    op.create_index(
        op.f("ix_session_focus_metrics_session_id"),
        "session_focus_metrics",
        ["session_id"],
        unique=True,
    )

    op.add_column(
        "user_profiles",
        sa.Column(
            "focus_monitoring_consent",
            sa.Boolean(),
            server_default=sa.text("false"),
            nullable=False,
        ),
    )
    op.add_column(
        "user_profiles",
        sa.Column(
            "focus_monitoring_consent_at",
            postgresql.TIMESTAMP(timezone=True),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column("user_profiles", "focus_monitoring_consent_at")
    op.drop_column("user_profiles", "focus_monitoring_consent")
    op.drop_index(op.f("ix_session_focus_metrics_session_id"), table_name="session_focus_metrics")
    op.drop_table("session_focus_metrics")
