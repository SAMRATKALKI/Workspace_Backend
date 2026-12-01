"""
PostgreSQL repository for WorkSpace session events.

Encapsulates SQLAlchemy queries for the ``session_events`` table. The
repository accepts an ``AsyncSession`` supplied by the application
dependency layer; it does not create its own engine or connection.
"""

from datetime import datetime
from typing import Optional

from sqlalchemy.dialects.postgresql import insert as pg_insert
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
        incident_id: Optional[str] = None,
        event_class: Optional[str] = None,
        dedup_key: Optional[str] = None,
    ) -> SessionEvent:
        """Persist a session event. Idempotent when `dedup_key` set (ON CONFLICT DO NOTHING)."""
        session_event = SessionEvent(
            session_id=session_id,
            user_id=user_id,
            type=event_type,
            content_type=content_type,
            distraction_score=distraction_score,
            focus_score=focus_score,
            fatigue_score=fatigue_score,
            timestamp=timestamp,
            incident_id=incident_id,
            event_class=event_class,
            dedup_key=dedup_key,
        )
        session.add(session_event)
        return session_event

    @staticmethod
    async def create_idempotent(
        session: AsyncSession,
        session_id: str,
        user_id: str,
        event_type: str,
        content_type: str,
        distraction_score: float,
        focus_score: Optional[float],
        fatigue_score: Optional[float],
        timestamp: datetime,
        incident_id: Optional[str] = None,
        event_class: Optional[str] = None,
        dedup_key: Optional[str] = None,
    ) -> None:
        """Insert with ON CONFLICT (session_id, dedup_key) DO NOTHING (duplicate delivery safe)."""
        if not dedup_key:
            await SessionEventRepository.create(
                session,
                session_id=session_id, user_id=user_id, event_type=event_type, content_type=content_type,
                distraction_score=distraction_score, focus_score=focus_score, fatigue_score=fatigue_score,
                timestamp=timestamp, incident_id=incident_id, event_class=event_class, dedup_key=dedup_key,
            )
            return
        stmt = pg_insert(SessionEvent).values(
            session_id=session_id, user_id=user_id, type=event_type, content_type=content_type,
            distraction_score=distraction_score, focus_score=focus_score, fatigue_score=fatigue_score,
            timestamp=timestamp, incident_id=incident_id, event_class=event_class, dedup_key=dedup_key,
        ).on_conflict_do_nothing(index_elements=[SessionEvent.session_id, SessionEvent.dedup_key])
        await session.execute(stmt)
