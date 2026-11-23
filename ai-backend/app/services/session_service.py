"""
Session management service.

This module handles session lifecycle management, persisting session data
to PostgreSQL through the session repository and session event repository.

PostgreSQL is the sole persistence layer.
"""

import hashlib
import logging
import uuid
from typing import Any, Dict, List, Optional
from datetime import datetime, timezone

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.session import Session as SessionRecord
from app.models.responses import SessionData
from app.repositories.session_event_repository import SessionEventRepository
from app.repositories.session_repository import SessionRepository
from app.repositories.study_plan_repository import DailyStudyPlanRepository
from app.repositories.user_repository import UserRepository
from app.services.study_plan_service import StudyPlanService

logger = logging.getLogger(__name__)


class SessionService:
    """Service for session management and persistence."""

    @staticmethod
    def generate_session_id() -> str:
        """Generate a cryptographically secure session ID.

        Returns:
            Session ID in format ``session_<uuid4hex>`` using uuid4.
            This makes guest session IDs unguessable (bearer capability),
            while the ``session_`` prefix preserves contract compatibility.
        """
        return f"session_{uuid.uuid4().hex}"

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
            timetable_entry_id=session.timetable_entry_id,
        )

    @staticmethod
    def check_session_access(
        session_user_id: str,
        claims: Optional[Dict[str, Any]],
        clerk_configured: bool,
    ) -> None:
        """Enforce session ownership per Phase A contract.

        Centralized here so event recording and session routes share identical
        authorization semantics. Uses HTTPException (401/403) for API callers.
        """
        if claims is not None:
            caller_id = claims.get("sub")
            if session_user_id != caller_id:
                raise HTTPException(status_code=403, detail="Access denied")
            return

        if session_user_id != "guest":
            if clerk_configured:
                raise HTTPException(
                    status_code=401,
                    detail="Invalid or missing authentication token",
                    headers={"WWW-Authenticate": "Bearer"},
                )
            raise HTTPException(status_code=403, detail="Access denied")

    @staticmethod
    async def _resolve_study_session_params(
        session: AsyncSession,
        *,
        user_id: str,
        timetable_entry_id: Optional[str],
        goal_minutes: Optional[int],
    ) -> tuple[str, Optional[int]]:
        """Validate a study-session start against the authenticated user's timetable.

        Returns ``(subject, goal_minutes)`` derived from the timetable entry.
        Client-supplied subject/duration are never trusted for study starts:
        they are derived from the database row and validated for consistency.
        """
        internal_user = await UserRepository.get_by_clerk_user_id(session, user_id)
        if internal_user is None:
            raise HTTPException(
                status_code=401,
                detail="Authentication required to start a study session",
                headers={"WWW-Authenticate": "Bearer"},
            )

        try:
            entry_id = uuid.UUID(timetable_entry_id)
        except (ValueError, TypeError, AttributeError):
            raise HTTPException(status_code=400, detail="Invalid timetable_entry_id")

        entry = await DailyStudyPlanRepository.get_entry_by_id(session, entry_id)
        if entry is None or entry.daily_plan is None or entry.daily_plan.user_id != internal_user.id:
            # Ownership is enforced against the timetable plan owner (internal
            # user), never against client-supplied data.
            raise HTTPException(status_code=404, detail="Timetable entry not found")

        if entry.entry_type != "session":
            raise HTTPException(status_code=400, detail="Timetable entry is not a study block")

        if entry.completed:
            raise HTTPException(status_code=400, detail="Timetable entry is already completed")

        subject = StudyPlanService.serialize_timetable_subject(entry)
        duration = StudyPlanService.entry_duration_minutes(entry)
        if duration > 0 and goal_minutes is not None and int(goal_minutes) != duration:
            raise HTTPException(
                status_code=400,
                detail="Goal minutes do not match the timetable entry duration",
            )
        resolved_goal = duration if duration > 0 else (goal_minutes or None)
        return subject, resolved_goal

    @staticmethod
    async def create_session(
        subject: str,
        user_id: str,
        goal_minutes: Optional[int] = None,
        *,
        session: AsyncSession,
        timetable_entry_id: Optional[str] = None,
    ) -> SessionData:
        """
        Create a new study session.

        Args:
            subject: Study subject/topic (derived from the timetable entry
                when ``timetable_entry_id`` is provided).
            user_id: User identifier (Clerk sub).
            goal_minutes: Optional goal in minutes (derived from the timetable
                entry duration when ``timetable_entry_id`` is provided).
            session: SQLAlchemy async session from the FastAPI dependency.
            timetable_entry_id: Optional timetable entry ID to start from.

        Returns:
            SessionData: Created session data
        """
        try:
            if not user_id:
                raise ValueError("User ID cannot be empty")
            if timetable_entry_id:
                if user_id == "guest":
                    raise HTTPException(
                        status_code=401,
                        detail="Authentication required to start a study session",
                        headers={"WWW-Authenticate": "Bearer"},
                    )
                subject, goal_minutes = await SessionService._resolve_study_session_params(
                    session,
                    user_id=user_id,
                    timetable_entry_id=timetable_entry_id,
                    goal_minutes=goal_minutes,
                )
            elif not subject:
                raise ValueError("Subject cannot be empty")

            # Lazy cleanup: complete expired sessions before any start or
            # active-session check so they no longer block new sessions.
            expired_ids = await SessionRepository.complete_expired_sessions(session)
            if expired_ids:
                # Persist the cleanup even if we end up returning the existing
                # session (the request transaction may be rolled back).
                await session.commit()

            # Per-user advisory lock serializes the check-then-insert so
            # concurrent starts (study or generic) yield exactly one active
            # session per user.
            lock_key = int.from_bytes(
                hashlib.md5(user_id.encode("utf-8")).digest()[:8], "big", signed=True
            )
            await session.execute(
                text("SELECT pg_advisory_xact_lock(:lock_key)"), {"lock_key": lock_key}
            )

            # Re-check after lazy cleanup + lock. An existing valid session is
            # returned for extension reconciliation instead of a generic error.
            active = await SessionRepository.get_active_by_user(session, user_id)
            if active:
                await session.commit()
                return SessionService._to_session_data(active[0])

            session_id = SessionService.generate_session_id()
            start_time = datetime.now(timezone.utc)

            session_record = await SessionRepository.create(
                session,
                session_id=session_id,
                subject=subject,
                user_id=user_id,
                goal_minutes=goal_minutes,
                start_time=start_time,
                timetable_entry_id=timetable_entry_id,
            )
            await session.commit()

            return SessionService._to_session_data(session_record)

        except HTTPException:
            # Validation errors (401/400/404) propagate unchanged so the
            # API returns the correct status codes.
            await session.rollback()
            raise
        except ValueError:
            raise
        except Exception as e:
            await session.rollback()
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
            await session.rollback()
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
    async def get_active_sessions_for_user(
        user_id: str,
        *,
        session: AsyncSession,
    ) -> List[SessionData]:
        """Get active sessions for a specific user, newest first.

        Lazy cleanup first: expired sessions are completed and the query is
        re-run so they never show up as active.
        """
        try:
            if not user_id:
                raise ValueError("User ID cannot be empty")
            expired_ids = await SessionRepository.complete_expired_sessions(session)
            if expired_ids:
                await session.commit()
            sessions = await SessionRepository.get_active_by_user(session, user_id)
            return [SessionService._to_session_data(session_record) for session_record in sessions]
        except ValueError:
            raise
        except Exception as e:
            logger.error(f"❌ Failed to get active sessions for user: {e}")
            raise RuntimeError(f"Active sessions retrieval failed: {str(e)}")

    @staticmethod
    async def record_event_validated(
        session_id: str,
        event_type: str,
        content_type: str,
        distraction_score: float,
        *,
        claims: Optional[Dict[str, Any]],
        clerk_configured: bool,
        focus_score: Optional[float] = None,
        fatigue_score: Optional[float] = None,
        session: AsyncSession,
    ) -> bool:
        """Validate session ownership (Phase A contract) then persist an event.

        Resolves the canonical event owner from the target session record after
        ownership validation; client-supplied user IDs must not be used for
        ownership or persistence decisions.

        Raises:
            HTTPException(400): missing/invalid session_id (validation)
            HTTPException(401): invalid/missing auth when required by contract
            HTTPException(403): ownership denied
            HTTPException(404): target session does not exist
            ValueError: invalid event field values
            RuntimeError: persistence failure (rolled back)
        """
        try:
            if not session_id:
                raise HTTPException(status_code=400, detail="Session ID cannot be empty")
            if not all([event_type, content_type]):
                raise ValueError("Required fields cannot be empty")

            session_record = await SessionRepository.get_by_id(session, session_id)
            if session_record is None:
                raise HTTPException(status_code=404, detail="Session not found")

            SessionService.check_session_access(
                session_record.user_id, claims, clerk_configured
            )

            await SessionEventRepository.create(
                session,
                session_id=session_id,
                user_id=session_record.user_id,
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

        except HTTPException:
            raise
        except ValueError:
            raise
        except Exception as e:
            await session.rollback()
            logger.error(f"❌ Failed to record event for session {session_id}: {e}")
            raise RuntimeError(f"Event recording failed: {str(e)}")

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
        """Persist an event (low-level). Callers must not bypass ownership checks.

        Prefer ``record_event_validated`` for API request paths so Phase A
        session ownership is enforced consistently.
        """
        try:
            if not all([session_id, user_id, event_type, content_type]):
                raise ValueError("Required fields cannot be empty")

            await SessionEventRepository.create(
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
            await session.rollback()
            logger.error(f"❌ Failed to record event: {e}")
            raise RuntimeError(f"Event recording failed: {str(e)}")
