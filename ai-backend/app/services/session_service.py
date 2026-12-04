"""
Session management service.

This module handles session lifecycle management, persisting session data
to PostgreSQL through the session repository and session event repository.

PostgreSQL is the sole persistence layer.
"""

import hashlib
import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.session import Session as SessionRecord
from app.models.responses import SessionData
from app.repositories.session_event_repository import SessionEventRepository
from app.repositories.session_repository import SessionRepository
from app.repositories.study_plan_repository import DailyStudyPlanRepository
from app.repositories.user_repository import StudyGoalRepository, UserRepository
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
            # Existing Phase G logic: completing a study session marks its
            # timetable entry completed in PostgreSQL; no re-pending on refresh.
            if session_record.timetable_entry_id:
                try:
                    await DailyStudyPlanRepository.mark_study_block_completed(
                        session, uuid.UUID(session_record.timetable_entry_id)
                    )
                except (ValueError, AttributeError):
                    # Non-timetable-entry sessions need no timetable update.
                    pass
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
        incident_id: Optional[str] = None,
        event_class: Optional[str] = None,
        dedup_key: Optional[str] = None,
        reject_completed: bool = False,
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

            # Completed sessions must not receive NEW metrics/events accidentally.
            if reject_completed and session_record.status == "completed":
                raise HTTPException(status_code=409, detail="Session already completed; no new events")

            _event_kwargs = dict(
                session_id=session_id,
                user_id=session_record.user_id,
                event_type=event_type,
                content_type=content_type,
                distraction_score=float(distraction_score),
                focus_score=float(focus_score) if focus_score is not None else None,
                fatigue_score=float(fatigue_score) if fatigue_score is not None else None,
                timestamp=datetime.now(timezone.utc),
                incident_id=incident_id,
                event_class=event_class,
                dedup_key=dedup_key,
            )
            if dedup_key:
                await SessionEventRepository.create_idempotent(session, **_event_kwargs)
            else:
                await SessionEventRepository.create(session, **_event_kwargs)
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


# ── Feature 3: daily study-time analytics (Consistency Over Time heatmap) ──

def _quantile(sorted_vals: List[float], p: float) -> float:
    """Deterministic linear-interpolation quantile of a sorted list."""
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return float(sorted_vals[0])
    pos = (n - 1) * p
    lo = int(pos)
    hi = min(lo + 1, n - 1)
    frac = pos - lo
    return float(sorted_vals[lo]) + (float(sorted_vals[hi]) - float(sorted_vals[lo])) * frac


def _quartile_thresholds(sorted_nonzero: List[float]) -> Dict[str, float]:
    """``q1/q2/q3`` of actual NONZERO days (deterministic; no randomness)."""
    return {
        "q1": _quantile(sorted_nonzero, 0.25),
        "q2": _quantile(sorted_nonzero, 0.50),
        "q3": _quantile(sorted_nonzero, 0.75),
    }


def _completion_level(
    duration_minutes: int,
    target_minutes: Optional[int],
    quartiles: Dict[str, float],
) -> int:
    """Deterministic intensity ``0..4``.

    Target-based when ``target_minutes`` (``study_goals.target_daily_minutes``)
    is known: ``0->0``; ``0<m<0.5T->1``; ``0.5T<=m<T->2``; ``m==T->3``;
    ``m>T->4``. Otherwise data-driven quartiles of actual NONZERO days:
    ``0->0``; ``>0->1``; ``>=q1->2``; ``>=q2->3``; ``>=q3->4``.
    No randomness; no magic constants; no fabricated data.
    """
    m = duration_minutes
    if m <= 0:
        return 0

    if target_minutes is not None and target_minutes > 0:
        t = float(target_minutes)
        if m < 0.5 * t:
            return 1
        if m < t:
            return 2
        if m == t:
            return 3
        return 4

    q1 = quartiles.get("q1", 0.0)
    q2 = quartiles.get("q2", 0.0)
    q3 = quartiles.get("q3", 0.0)
    if m >= q3:
        return 4
    if m >= q2:
        return 3
    if m >= q1:
        return 2
    return 1


# `_completion_level` / `_quartile_thresholds` exposed on SessionService.
SessionService._completion_level = staticmethod(_completion_level)  # type: ignore[attr-defined]
SessionService._quartile_thresholds = staticmethod(_quartile_thresholds)  # type: ignore[attr-defined]


async def _get_daily_study_time(
    session: AsyncSession,
    *,
    user_id: str,
    from_date: date,
    to_date: date,
    timezone_name: str = "UTC",
) -> Dict[str, Any]:
    """Aggregate actual study duration per calendar day.

    Completed sessions only; duration = ``end_time - start_time`` clamped to
    >= 0; ``end_time`` required and ``end_time > start_time``; whole session
    duration attributed to calendar day of ``start_time`` in ``timezone_name``;
    ``generate_series`` zero-fill; contiguous ascending; strict per-user
    isolation (``user_id = :user_id``); no fabricated data.
    """
    try:
        tz = ZoneInfo(timezone_name)
    except Exception as exc:  # invalid IANA timezone
        raise ValueError(f"Invalid timezone: {timezone_name}") from exc

    if to_date < from_date:
        raise ValueError("`to` must not be before `from`")

    # Resolve daily target from study_goals (optional; never fabricated).
    target_minutes: Optional[int] = None
    internal_user = await UserRepository.get_by_clerk_user_id(session, user_id)
    if internal_user is not None:
        goal = await StudyGoalRepository.get_by_user_id(session, internal_user.id)
        if goal is not None and goal.target_daily_minutes is not None:
            target_minutes = int(goal.target_daily_minutes)

    sql = text(
        """
        SELECT
            d.day::date AS day,
            COALESCE(a.seconds, 0)::double precision AS seconds,
            COALESCE(a.sessions_count, 0)::int AS sessions_count
        FROM generate_series(
                CAST(:from_date AS date),
                CAST(:to_date AS date),
                interval '1 day'
             ) AS d(day)
        LEFT JOIN (
            SELECT
                (start_time AT TIME ZONE :tz)::date AS day,
                SUM(GREATEST(EXTRACT(EPOCH FROM (end_time - start_time)), 0)) AS seconds,
                COUNT(*) AS sessions_count
            FROM sessions
            WHERE user_id = :user_id
              AND status = 'completed'
              AND end_time IS NOT NULL
              AND end_time > start_time
              AND (start_time AT TIME ZONE :tz)::date
                  BETWEEN CAST(:from_date AS date) AND CAST(:to_date AS date)
            GROUP BY (start_time AT TIME ZONE :tz)::date
        ) a ON a.day = d.day::date
        ORDER BY d.day ASC
        """
    )

    result = await session.execute(
        sql,
        {
            "user_id": user_id,
            "tz": timezone_name,
            "from_date": from_date,
            "to_date": to_date,
        },
    )
    rows = result.fetchall()

    # First pass: raw per-day aggregates.
    raw_days: List[Dict[str, Any]] = []
    for row in rows:
        day_val = row[0]
        seconds = float(row[1] or 0.0)
        sessions_count = int(row[2] or 0)
        duration_seconds = int(round(seconds))
        duration_minutes = int(round(seconds / 60.0))
        if isinstance(day_val, datetime):
            day_str = day_val.date().isoformat()
        elif isinstance(day_val, date):
            day_str = day_val.isoformat()
        else:
            day_str = str(day_val)[:10]
        raw_days.append(
            {
                "date": day_str,
                "duration_seconds": duration_seconds,
                "duration_minutes": duration_minutes,
                "sessions_count": sessions_count,
            }
        )

    # Deterministic intensity thresholds.
    nonzero_minutes = sorted(
        float(d["duration_minutes"]) for d in raw_days if d["duration_minutes"] > 0
    )
    quartiles = _quartile_thresholds(nonzero_minutes)

    if target_minutes is not None and target_minutes > 0:
        thresholds: Dict[str, Any] = {
            "mode": "target",
            "target_daily_minutes": target_minutes,
            "level_1_min_minutes": 0,
            "level_2_min_minutes": 0.5 * target_minutes,
            "level_3_min_minutes": target_minutes,
            "level_4_min_minutes": target_minutes,
        }
    else:
        thresholds = {
            "mode": "quartiles",
            "target_daily_minutes": None,
            "q1": quartiles["q1"],
            "q2": quartiles["q2"],
            "q3": quartiles["q3"],
        }

    days: List[Dict[str, Any]] = []
    for d in raw_days:
        days.append(
            {
                "date": d["date"],
                "duration_seconds": d["duration_seconds"],
                "duration_minutes": d["duration_minutes"],
                "sessions_count": d["sessions_count"],
                "completion_level": _completion_level(
                    d["duration_minutes"], target_minutes, quartiles
                ),
            }
        )

    return {
        "timezone": timezone_name,
        "from": from_date.isoformat(),
        "to": to_date.isoformat(),
        "days": days,
        "daily_target_minutes": target_minutes,
        "thresholds": thresholds,
    }


# `get_daily_study_time` exposed on SessionService.
SessionService.get_daily_study_time = _get_daily_study_time  # type: ignore[attr-defined]


async def _get_study_capacity_growth(
    session: AsyncSession,
    *,
    user_id: str,
    timezone_name: str = "UTC",
    n_parts: int = 4,
) -> Dict[str, Any]:
    """Return per-day Study Capacity Growth from PostgreSQL; no fabricated data.

    FocusScore = average non-NULL session_focus_metrics.focus_score for the day.
    StudyTime = actual completed duration for the day. StudyTimeAttainment =
    min(100, minutes / target_daily_minutes * 100), NULL when no target.
    PI = sqrt(FocusScore * StudyTimeAttainment), NULL unless both are present.
    """
    try:
        tz = ZoneInfo(timezone_name)
    except Exception as exc:
        raise ValueError(f"Invalid timezone: {timezone_name}") from exc

    if n_parts < 1:
        raise ValueError("n_parts must be positive")

    local_now = datetime.now(tz)
    to_date = local_now.date()
    from_date = to_date - timedelta(days=n_parts - 1)

    target_minutes: Optional[int] = None
    internal_user = await UserRepository.get_by_clerk_user_id(session, user_id)
    if internal_user is not None:
        goal = await StudyGoalRepository.get_by_user_id(session, internal_user.id)
        if goal is not None and goal.target_daily_minutes is not None:
            target_minutes = int(goal.target_daily_minutes)

    sql = text(
        """
        SELECT
            d.day::date AS day,
            a.focus_score,
            COALESCE(a.study_time_minutes, 0)::double precision AS study_time_minutes,
            COALESCE(a.sessions_count, 0)::int AS sessions_count
        FROM generate_series(
                CAST(:from_date AS date),
                CAST(:to_date AS date),
                interval '1 day'
             ) AS d(day)
        LEFT JOIN (
            SELECT
                (s.start_time AT TIME ZONE :tz)::date AS day,
                AVG(sfm.focus_score) FILTER (WHERE sfm.focus_score IS NOT NULL) AS focus_score,
                SUM(GREATEST(EXTRACT(EPOCH FROM (s.end_time - s.start_time)) / 60.0, 0)) AS study_time_minutes,
                COUNT(DISTINCT s.id)::int AS sessions_count
            FROM sessions s
            LEFT JOIN session_focus_metrics sfm ON sfm.session_id = s.id
            WHERE s.user_id = :user_id
              AND s.status = 'completed'
              AND s.end_time IS NOT NULL
              AND s.end_time > s.start_time
              AND (s.start_time AT TIME ZONE :tz)::date
                  BETWEEN CAST(:from_date AS date) AND CAST(:to_date AS date)
            GROUP BY (s.start_time AT TIME ZONE :tz)::date
        ) a ON a.day = d.day::date
        ORDER BY d.day ASC
        """
    )

    result = await session.execute(
        sql,
        {
            "user_id": user_id,
            "tz": timezone_name,
            "from_date": from_date,
            "to_date": to_date,
        },
    )
    rows = result.fetchall()

    days: List[Dict[str, Any]] = []
    history: List[Dict[str, Any]] = []
    previous_pi: Optional[float] = None
    for row in rows:
        day_val = row[0]
        focus_score = row[1]
        study_time_minutes = float(row[2] or 0.0)
        sessions_count = int(row[3] or 0)

        if isinstance(day_val, datetime):
            day_str = day_val.date().isoformat()
        elif isinstance(day_val, date):
            day_str = day_val.isoformat()
        else:
            day_str = str(day_val)[:10]

        focus_score_val = float(focus_score) if focus_score is not None else None
        if target_minutes is not None and target_minutes > 0:
            study_time_attainment = min(100.0, (study_time_minutes / float(target_minutes)) * 100.0)
        else:
            study_time_attainment = None

        if focus_score_val is not None and study_time_attainment is not None:
            pi = (focus_score_val * study_time_attainment) ** 0.5
        else:
            pi = None

        point = {
            "date": day_str,
            "focus_score": focus_score_val,
            "study_time_minutes": study_time_minutes,
            "sessions_count": sessions_count,
            "daily_target_minutes": target_minutes,
            "study_time_attainment": study_time_attainment,
            "pi": pi,
        }
        days.append(point)

        diff = None
        if pi is not None and previous_pi is not None:
            diff = pi - previous_pi
        history.append(
            {
                **point,
                "period": f"DAY {len(history) + 1}",
                "studyTime": study_time_minutes / 60.0,
                "focusScore": focus_score_val,
                "productivityIndex": pi,
                "diff": diff,
            }
        )
        previous_pi = pi

    current_score = history[-1]["productivityIndex"] if history else None
    latest_pi = current_score
    week_trend = None
    if latest_pi is not None:
        first_pi = history[0]["productivityIndex"]
        if first_pi not in (None, 0):
            week_trend = ((latest_pi - first_pi) / first_pi) * 100.0

    return {
        "timezone": timezone_name,
        "from": from_date.isoformat(),
        "start_date": from_date.isoformat(),
        "to": to_date.isoformat(),
        "n_parts": n_parts,
        "daily_target_minutes": target_minutes,
        "currentScore": current_score,
        "weekTrend": week_trend,
        "history": history,
        "days": days,
    }


# `get_study_capacity_growth` exposed on SessionService.
SessionService.get_study_capacity_growth = _get_study_capacity_growth  # type: ignore[attr-defined]
