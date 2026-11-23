"""study_lifecycle_timetable_completion

Revision ID: e7f8a9b0c1d2
Revises: a1b2c3d4e5f6
Create Date: 2026-11-19 00:00:00.000000

Additive study-lifecycle columns (Phase G, integrated Study Session
Lifecycle):
  - daily_study_plan_entries.completed / completed_at: marks timetable study
    blocks as completed (displayed green in the timetable).
  - sessions.timetable_entry_id: associates an active study session with its
    timetable study block for ownership validation and completion marking.
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "e7f8a9b0c1d2"
down_revision: Union[str, Sequence[str], None] = "a1b2c3d4e5f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "daily_study_plan_entries",
        sa.Column("completed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.add_column(
        "daily_study_plan_entries",
        sa.Column(
            "completed_at",
            postgresql.TIMESTAMP(timezone=True),
            nullable=True,
        ),
    )
    op.add_column(
        "sessions",
        sa.Column("timetable_entry_id", sa.String(length=64), nullable=True),
    )
    op.create_index(
        "ix_sessions_timetable_entry_id", "sessions", ["timetable_entry_id"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_sessions_timetable_entry_id", table_name="sessions")
    op.drop_column("sessions", "timetable_entry_id")
    op.drop_column("daily_study_plan_entries", "completed_at")
    op.drop_column("daily_study_plan_entries", "completed")
