"""
Session management service.

This module handles session lifecycle management, persisting session data
to PostgreSQL through the session repository and session event repository.

The MongoDB-backed implementation was migrated during the Day 2
repository-layer task; the MongoDB infrastructure itself remains intact
for unmigrated subsystems.
"""

import logging
from typing import Any, Dict, List, Optional
from datetime import datetime, timezone

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.session import Session as SessionRecord
from app.models.responses import SessionData
from app.repositories.session_event_repository import SessionEventRepository
from app.repositories.session_repository import SessionRepository

logger = logging.getLogger(__name__)


class SessionService:
    """Service for session management and persistence."""

    @staticmethod
    def _to_session_data(session: SessionRecord) -> SessionData:
        """Map a PostgreSQL session ORM record to the API response model."""
        return SessionData(
            id=session.id,
            user_id=session.user_id,
            subject=session.subject,
            goal_minutes=session.goal_minutes,
            status=session.status,
            start_time=(
                session.start_time.isoformat().replace("+00:00", "Z")
                if session.start_time
                else ""
            ),
            end_time=(
                session.end_time.isoformat().replace("+00:00", "Z")
                if session.end_time
                else None
            ),
            average_focus=session.average_focus,
            scores=list(session.scores or []),
            timeline=session.timeline or [],
            sites=session.sites or [],
        )

    @staticmethod
    async def create_session(
        subject: str,
        user_id: str,
        goal_minutes: Optional[int] = None,
        *,
        session: AsyncSession,
    ) -> SessionData:
        """
        Create a new study session.

        Args:
            subject: Study subject/topic
            user_id: User identifier
            goal_minutes: Optional goal in minutes
            session: SQLAlchemy async session from the FastAPI dependency

        Returns:
            SessionData: Created session data
        """
        try:
            if not subject:
                raise ValueError("Subject cannot be empty")
            if not user_id:
                raise ValueError("User ID cannot be empty")

            session_id = f"session_{int(datetime.now(timezone.utc).timestamp() * 1000)}"
            start_time = datetime.now(timezone.utc)

            session_record = await SessionRepository.create(
                session,
                session_id=session_id,
                subject=subject,
                user_id=user_id,
                goal_minutes=goal_minutes,
                start_time=start_time,
            )
            await session.commit()

            return SessionService._to_session_data(session_record)

        except ValueError:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to create session: {e}")
            raise RuntimeError(f"Session creation failed: {str(e)}")

    @staticmethod
    async def get_session(
        session_id: str,
        *,
        session: AsyncSession,
    ) -> Optional[SessionData]:
        """
        Retrieve session by ID.

        Args:
            session_id: Session identifier
            session: SQLAlchemy async session from the FastAPI dependency

        Returns:
            SessionData: Session data if found, None otherwise
        """
        try:
            if not session_id:
                raise ValueError("Session ID cannot be empty")

            session_record = await SessionRepository.get_by_id(session, session_id)
            if not session_record:
                return None

            return SessionService._to_session_data(session_record)

        except ValueError:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to retrieve session: {e}")
            raise RuntimeError(f"Session retrieval failed: {str(e)}")

    @staticmethod
    async def update_session(
        session_id: str,
        average_focus: float,
        scores: List[float],
        timeline: Optional[List[Dict[str, Any]]] = None,
        sites: Optional[List[Dict[str, Any]]] = None,
        *,
        session: AsyncSession,
    ) -> SessionData:
        """
        Update session with completion data.

        Args:
            session_id: Session identifier
            average_focus: Average focus score
            scores: List of focus scores over time
            timeline: Optional timeline of events
            sites: Optional list of visited sites
            session: SQLAlchemy async session from the FastAPI dependency

        Returns:
            SessionData: Updated session data
        """
        try:
            if not session_id:
                raise ValueError("Session ID cannot be empty")
            if not isinstance(scores, list) or not scores:
                raise ValueError("Scores must be a non-empty list")
            if not (0 <= average_focus <= 100):
                raise ValueError("Average focus must be between 0 and 100")

            session_record = await SessionRepository.update(
                session,
                session_id=session_id,
                average_focus=average_focus,
                scores=scores,
                timeline=timeline,
                sites=sites,
            )
            await session.commit()

            return SessionService._to_session_data(session_record)

        except ValueError:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to update session: {e}")
            raise RuntimeError(f"Session update failed: {str(e)}")

    @staticmethod
    async def get_user_sessions(
        user_id: str,
        *,
        session: AsyncSession,
    ) -> List[SessionData]:
        """
        Get all sessions for a user.

        Args:
            user_id: User identifier
            session: SQLAlchemy async session from the FastAPI dependency

        Returns:
            List[SessionData]: List of user sessions
        """
        try:
            if not user_id:
                raise ValueError("User ID cannot be empty")

            sessions = await SessionRepository.get_by_user(session, user_id)
            return [SessionService._to_session_data(session_record) for session_record in sessions]

        except ValueError:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to get user sessions: {e}")
            raise RuntimeError(f"User sessions retrieval failed: {str(e)}")

    @staticmethod
    async def get_active_sessions(
        *,
        session: AsyncSession,
    ) -> List[SessionData]:
        """
        Get all currently active sessions.

        Args:
            session: SQLAlchemy async session from the FastAPI dependency

        Returns:
            List[SessionData]: List of active sessions
        """
        try:
            sessions = await SessionRepository.get_active(session)
            return [SessionService._to_session_data(session_record) for session_record in sessions]

        except Exception as e:
            logger.error(f"❌ Failed to get active sessions: {e}")
            raise RuntimeError(f"Active sessions retrieval failed: {str(e)}")

    @staticmethod
    async def record_event(
        session_id: str,
        user_id: str,
        event_type: str,
        content_type: str,
        distraction_score: float,
        focus_score: Optional[float] = None,
        fatigue_score: Optional[float] = None,
        *,
        session: AsyncSession,
    ) -> bool:
        """
        Record an event for analytics and tracking.

        Args:
            session_id: Session identifier
            user_id: User identifier
            event_type: Type of event (screen_analysis, tab_analysis, etc.)
            content_type: Content classification
            distraction_score: Distraction score
            focus_score: Optional focus score
            fatigue_score: Optional fatigue score
            session: SQLAlchemy async session from the FastAPI dependency

        Returns:
            bool: True if event was recorded successfully
        """
        try:
            if not all([session_id, user_id, event_type, content_type]):
                raise ValueError("Required fields cannot be empty")

            session_event_record = await SessionEventRepository.create(
                session,
                session_id=session_id,
                user_id=user_id,
                event_type=event_type,
                content_type=content_type,
                distraction_score=float(distraction_score),
                focus_score=float(focus_score) if focus_score is not None else None,
                fatigue_score=float(fatigue_score) if fatigue_score is not None else None,
                timestamp=datetime.now(timezone.utc),
            )
            await session.commit()

            logger.debug(f"📊 Event recorded: {event_type} for session {session_id}")
            return True

        except ValueError:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to record event: {e}")
            raise RuntimeError(f"Event recording failed: {str(e)}")
