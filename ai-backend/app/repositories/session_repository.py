"""
PostgreSQL repository for WorkSpace study sessions.

Encapsulates SQLAlchemy queries for the ``sessions`` table. The
repository accepts an ``AsyncSession`` supplied by the application
dependency layer; it does not create its own engine or connection.
"""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..models.db.session import Session


class SessionRepository:
    """Repository for PostgreSQL study session persistence."""

    @staticmethod
    async def create(
        session: AsyncSession,
        session_id: str,
        subject: str,
        user_id: str,
        goal_minutes: Optional[int],
        start_time: datetime,
    ) -> Session:
        """Persist a new study session."""
        session_record = Session(
            id=session_id,
            user_id=user_id,
            subject=subject,
            goal_minutes=goal_minutes,
            status="active",
            start_time=start_time,
            end_time=None,
            average_focus=0.0,
            scores=[],
            timeline=[],
            sites=[],
        )
        session.add(session_record)
        return session_record

    @staticmethod
    async def get_by_id(session: AsyncSession, session_id: str) -> Optional[Session]:
        """Get a session by its application-generated ID."""
        result = await session.execute(
            select(Session).where(Session.id == session_id)
        )
        return result.scalar_one_or_none()

    @staticmethod
    async def update(
        session: AsyncSession,
        session_id: str,
        average_focus: float,
        scores: List[float],
        timeline: Optional[List[Dict[str, Any]]],
        sites: Optional[List[Dict[str, Any]]],
    ) -> Session:
        """Mark a session as completed and persist its final metrics."""
        result = await session.execute(
            select(Session).where(Session.id == session_id)
        )
        session_record = result.scalar_one_or_none()
        if session_record is None:
            raise ValueError(f"Session not found: {session_id}")

        session_record.status = "completed"
        session_record.end_time = datetime.now(timezone.utc)
        session_record.average_focus = average_focus
        session_record.scores = scores
        session_record.timeline = timeline
        session_record.sites = sites
        return session_record

    @staticmethod
    async def get_by_user(session: AsyncSession, user_id: str) -> List[Session]:
        """Get all sessions for a user, newest first."""
        result = await session.execute(
            select(Session)
            .where(Session.user_id == user_id)
            .order_by(Session.start_time.desc())
        )
        return list(result.scalars().all())

    @staticmethod
    async def get_active(session: AsyncSession) -> List[Session]:
        """Get all currently active sessions, newest first."""
        result = await session.execute(
            select(Session).where(Session.status == "active").order_by(Session.start_time.desc())
        )
        return list(result.scalars().all())

    @staticmethod
    async def get_active_by_user(session: AsyncSession, user_id: str) -> List[Session]:
        """Get active sessions for a specific user, newest first."""
        result = await session.execute(
            select(Session)
            .where(Session.status == "active", Session.user_id == user_id)
            .order_by(Session.start_time.desc())
        )
        return list(result.scalars().all())
