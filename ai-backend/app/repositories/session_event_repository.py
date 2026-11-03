"""
PostgreSQL repository for WorkSpace session events.

Encapsulates SQLAlchemy queries for the ``session_events`` table. The
repository accepts an ``AsyncSession`` supplied by the application
dependency layer; it does not create its own engine or connection.
"""

from datetime import datetime
from typing import Optional

from sqlalchemy.ext.asyncio import AsyncSession

from ..models.db.session_event import SessionEvent


class SessionEventRepository:
    """Repository for PostgreSQL session event persistence."""

    @staticmethod
    async def create(
        session: AsyncSession,
        session_id: str,
        user_id: str,
        event_type: str,
        content_type: str,
        distraction_score: float,
        focus_score: Optional[float],
        fatigue_score: Optional[float],
        timestamp: datetime,
    ) -> SessionEvent:
        """Persist a session event."""
        session_event = SessionEvent(
            session_id=session_id,
            user_id=user_id,
            type=event_type,
            content_type=content_type,
            distraction_score=distraction_score,
            focus_score=focus_score,
            fatigue_score=fatigue_score,
            timestamp=timestamp,
        )
        session.add(session_event)
        return session_event
