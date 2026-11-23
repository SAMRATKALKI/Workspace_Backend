"""
PostgreSQL ORM model for the WorkSpace `sessions` table.

PostgreSQL ORM model for the WorkSpace `sessions` table.

Design decisions (Phase 2.4 — model design only):

- `id` remains a VARCHAR primary key using the existing application-generated
  session ID format (`session_<timestamp>`).
- `user_id` is indexed but intentionally NOT a foreign key yet (no PostgreSQL
  `users` table exists in this migration phase).
- `status` is indexed but intentionally NOT unique (many sessions may share
  the same status value).
- `start_time` / `end_time` use timezone-aware PostgreSQL timestamps.
- `scores` uses a PostgreSQL float array; `timeline` / `sites` use JSONB.

No database tables are created by this module.
"""

from datetime import datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import Float, Index, Integer, String
from sqlalchemy.dialects.postgresql import ARRAY, JSONB, TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base


class Session(Base):
    """PostgreSQL ORM model for study sessions."""

    __tablename__ = "sessions"
    __table_args__ = (
        # Efficient access for user session listings ordered by start time.
        Index("ix_sessions_user_id_start_time", "user_id", "start_time"),
        # Efficient access for active session lookups ordered by start time.
        Index("ix_sessions_status_start_time", "status", "start_time"),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True, nullable=False)
    user_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    subject: Mapped[str] = mapped_column(String, nullable=False)
    goal_minutes: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    status: Mapped[str] = mapped_column(String, nullable=False, index=True)
    start_time: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, index=True
    )
    end_time: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )
    average_focus: Mapped[float] = mapped_column(
        Float, nullable=False, default=0.0
    )
    scores: Mapped[List[float]] = mapped_column(
        ARRAY(Float), nullable=False, default=list
    )
    timeline: Mapped[Optional[List[Dict[str, Any]]]] = mapped_column(
        JSONB, nullable=True
    )
    sites: Mapped[Optional[List[Dict[str, Any]]]] = mapped_column(
        JSONB, nullable=True
    )
    # Phase G: timetable entry this session started from (null for generic sessions).
    timetable_entry_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)

    session_events: Mapped[List["SessionEvent"]] = relationship(
        back_populates="session"
    )
