"""
PostgreSQL ORM model for the WorkSpace `session_events` table.

PostgreSQL ORM model for the WorkSpace `session_events` table.

Design decisions (Phase 2.4 — model design only):

- `id` is a BIGINT auto-incrementing primary key.
- `session_id` references `sessions.id` via a real PostgreSQL foreign key and
  is indexed (a session has many events).
- `session_id` is intentionally NOT unique (one session can contain many events).
- `type` / `content_type` / scores use plain VARCHAR / FLOAT types.
- `timestamp` uses a timezone-aware PostgreSQL timestamp.

No database tables are created by this module.
"""

from datetime import datetime
from typing import Optional

from sqlalchemy import BigInteger, Float, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.dialects.postgresql import TIMESTAMP
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base
from .session import Session


class SessionEvent(Base):
    """PostgreSQL ORM model for session events."""

    __tablename__ = "session_events"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    session_id: Mapped[str] = mapped_column(
        ForeignKey("sessions.id"), nullable=False, index=True
    )
    user_id: Mapped[str] = mapped_column(String, nullable=False, index=True)
    type: Mapped[str] = mapped_column(String, nullable=False)
    content_type: Mapped[str] = mapped_column(String, nullable=False)
    distraction_score: Mapped[float] = mapped_column(Float, nullable=False)
    focus_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    fatigue_score: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    timestamp: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, index=True
    )
    # Focus browser-distraction: incident correlation + event class + idempotent dedup
    incident_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True, index=True)
    event_class: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    dedup_key: Mapped[Optional[str]] = mapped_column(String(256), nullable=True, index=True)

    __table_args__ = (
        # Efficient access for per-user event timelines ordered by timestamp.
        Index("ix_session_events_user_id_timestamp", "user_id", "timestamp"),
        UniqueConstraint("session_id", "dedup_key", name="uq_session_events_session_id_dedup_key"),
    )

    session: Mapped["Session"] = relationship(back_populates="session_events")
