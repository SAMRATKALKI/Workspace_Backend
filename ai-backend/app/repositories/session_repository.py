"""
PostgreSQL repository for WorkSpace study sessions.

Encapsulates SQLAlchemy queries for the ``sessions`` table. The
repository accepts an ``AsyncSession`` supplied by the application
dependency layer; it does not create its own engine or connection.
"""

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..core.config import get_settings
from ..models.db.session import Session


class SessionRepository:
    """Repository for PostgreSQL study session persistence."""

    @staticmethod
    async def complete_expired_sessions(session: AsyncSession) -> List[str]:
        """Idempotently complete active sessions whose effective deadline has
        passed (deadline + grace period, using server time).

        The deadline is derived from PostgreSQL-owned fields:
        ``start_time + COALESCE(goal_minutes, default_duration)`` minutes.
        Only ``status``/``end_time`` are written; original timestamps and
        durations are preserved. The ``status='active'`` predicate makes the
        update idempotent: completed sessions are never revisited.

        Returns the IDs of sessions completed by this call.
        """
        settings = get_settings()
        grace = timedelta(minutes=settings.session_expiry_grace_minutes)
        planned_minutes = func.coalesce(
            Session.goal_minutes, settings.session_default_duration_minutes
        )
        deadline_expr = Session.start_time + planned_minutes * text(
            "interval '1 minute'"
        )
        result = await session.execute(
            update(Session)
            .where(
                Session.status == "active",
                deadline_expr + grace <= func.now(),
            )
            .values(status="completed", end_time=func.now())
            .returning(Session.id)
        )
        return [str(sid) for sid in result.scalars().all()]

    @staticmethod
    async def create(
        session: AsyncSession,
        session_id: str,
        subject: str,
        user_id: str,
        goal_minutes: Optional[int],
        start_time: datetime,
        timetable_entry_id: Optional[str] = None,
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
            timetable_entry_id=timetable_entry_id,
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
        """Mark a session as completed and persist its final metrics.

        Idempotent: if the session is already completed, the existing record
        is returned unchanged (metrics/end_time are not overwritten) so
        repeated completion calls (automatic expiry, extension retries) are
        safe.
        """
        result = await session.execute(
            select(Session).where(Session.id == session_id)
        )
        session_record = result.scalar_one_or_none()
        if session_record is None:
            raise ValueError(f"Session not found: {session_id}")

        if session_record.status == "completed":
            return session_record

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
