"""Session expiry lifecycle (real PostgreSQL integration).

Covers the deadline-based session expiry policy:

- Lazy cleanup: ``SessionRepository.complete_expired_sessions`` completes
  sessions whose effective deadline (start + planned duration + grace period)
  has passed, using server time, without deleting rows.
- Expiry boundary: sessions are still active just before deadline + grace and
  completed just after; the boundary is not extended by status checks.
- Idempotent cleanup: running cleanup repeatedly changes nothing and returns
  the same IDs only while sessions are expired.
- Lazy cleanup before session start: an expired session no longer blocks new
  starts — the stale one is completed and a fresh session is created.
- Existing-session reconciliation: ``POST /session/start`` returns the
  existing valid active session instead of a generic error.
- Database active-session invariant: concurrent starts produce exactly one
  active session per user.

Safety:
- Uses the dedicated test database (workspace_test); fails closed if the
  runtime DB identity is not exactly that.
- Creates/cleans up only records for uniquely identifiable test users/subs;
  other users' rows are never modified.
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

# Prefer explicit test DB configuration; do not silently fall back to dev/prod.
_TEST_DB_URL_OVERRIDE = os.getenv("WORKSPACE_TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
if _TEST_DB_URL_OVERRIDE:
    os.environ["DATABASE_URL"] = _TEST_DB_URL_OVERRIDE

from app.core import database as db_core  # noqa: E402
from app.core.config import get_settings  # noqa: E402

try:
    get_settings.cache_clear()
except Exception:
    pass
db_core._async_engine = None
db_core._async_session_factory = None

from app.main import app  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402
from app.repositories.session_repository import SessionRepository  # noqa: E402
from app.services.study_plan_service import StudyPlanService  # noqa: E402
from app.services.user_service import UserService  # noqa: E402
from app.repositories.study_plan_repository import (  # noqa: E402
    PERSISTENT_TIMETABLE_SENTINEL_DATE,
)

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
SUBJECT_PREFIX = "EXPIRY_"


def run(coro):
    return asyncio.run(coro)


def _pg_available() -> bool:
    settings = get_settings()
    if not settings.database_url:
        return False
    try:
        async def ping():
            eng = create_async_engine(settings.database_url, pool_pre_ping=True)
            try:
                async with asyncio.timeout(5):
                    async with eng.connect() as conn:
                        await conn.execute(text("SELECT 1"))
                return True
            finally:
                await eng.dispose()

        return run(ping())
    except Exception:
        return False


PG_AVAILABLE = _pg_available()
requires_pg = pytest.mark.skipif(
    not PG_AVAILABLE, reason="PostgreSQL DATABASE_URL not available/reachable"
)


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


def _db_session_factory():
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    return engine, factory


async def _assert_expected_test_database(factory):
    async with factory() as db:
        result = await db.execute(text("SELECT current_database()"))
        current_db = result.scalar_one()
    assert current_db == EXPECTED_TEST_DB_NAME, (
        f"Refusing to run: connected database is '{current_db}', expected '{EXPECTED_TEST_DB_NAME}'"
    )


async def _reset_app_db_engine():
    try:
        from app.core import database as db_core2

        await db_core2.close_postgresql_connection()
    except Exception:
        pass


def _new_clerk_sub(tag: str) -> str:
    return f"expiry_{tag}_{uuid.uuid4().hex[:8]}_sub"


def _new_test_session_id(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def _auth(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@asynccontextmanager
async def _patched_auth_context(token_map: Dict[str, Dict[str, Any]]):
    """Deterministic Clerk verification boundary for expiry tests."""
    import app.api.routes.session as session_routes
    import app.core.auth as auth_core

    settings = get_settings()
    original_clerk_url = settings.clerk_jwks_url
    originals = {
        "session_routes": session_routes.verify_clerk_token,
        "auth_core": auth_core.verify_clerk_token,
        "get_jwks": auth_core.get_jwks,
        "cache": auth_core._jwks_cache,
        "cache_exp": auth_core._jwks_cache_expires_at,
    }

    async def fake_verify(authorization: Optional[str] = None):
        if not authorization or not authorization.startswith("Bearer "):
            return None
        token = authorization.split(" ", 1)[1].strip()
        return token_map.get(token)

    async def fake_get_jwks(force_refresh: bool = False):
        return {"keys": []}

    if not original_clerk_url:
        settings.clerk_jwks_url = "https://test.local/jwks"
    session_routes.verify_clerk_token = fake_verify
    auth_core.verify_clerk_token = fake_verify
    auth_core.get_jwks = fake_get_jwks
    auth_core._jwks_cache = {"keys": []}
    auth_core._jwks_cache_expires_at = float("inf")
    try:
        yield
    finally:
        settings.clerk_jwks_url = original_clerk_url
        session_routes.verify_clerk_token = originals["session_routes"]
        auth_core.verify_clerk_token = originals["auth_core"]
        auth_core.get_jwks = originals["get_jwks"]
        auth_core._jwks_cache = originals["cache"]
        auth_core._jwks_cache_expires_at = originals["cache_exp"]


async def _seed_user(clerk_sub: str):
    engine, factory = _db_session_factory()
    try:
        async with factory() as db:
            return await UserService.get_or_create_internal_user(db, clerk_sub)
    finally:
        await engine.dispose()


@asynccontextmanager
async def _engine_factory():
    engine, factory = _db_session_factory()
    try:
        yield factory
    finally:
        await engine.dispose()


def _entry(pos: int, entry_type: str, start: str, end: str, subject: str) -> Dict[str, Any]:
    return {
        "entry_type": entry_type,
        "start_time": start,
        "end_time": end,
        "cells": {"work": {"value": subject}} if subject else {},
        "position": pos,
    }


async def _seed_timetable(factory, user_id, entries: List[Dict[str, Any]]):
    async with factory() as db:
        plan = await StudyPlanService.create_daily_plan(
            db, user_id=user_id, plan_date=PERSISTENT_TIMETABLE_SENTINEL_DATE,
            template_id=None, entries=entries,
        )
        await db.commit()
        return plan["id"]


async def _get_first_study_block(factory, user_id) -> Dict[str, Any]:
    async with factory() as db:
        timetable = await StudyPlanService.get_timetable_for_extension(db, user_id=user_id)
    return timetable["study_blocks"][0]


async def _cleanup_sessions(factory, session_ids: List[str]):
    async with factory() as db:
        for sid in session_ids:
            if not sid:
                continue
            await db.execute(delete(SessionRow).where(SessionRow.id == sid))
        await db.commit()


async def _backdate_session_start(factory, session_id: str, start_time: datetime) -> None:
    async with factory() as db:
        row = (await db.execute(select(SessionRow).where(SessionRow.id == session_id))).scalar_one()
        row.start_time = start_time
        await db.commit()


async def _get_session_row(factory, session_id: str) -> SessionRow:
    async with factory() as db:
        row = (await db.execute(select(SessionRow).where(SessionRow.id == session_id))).scalar_one()
        return row


def _grace_minutes() -> int:
    return int(get_settings().session_expiry_grace_minutes)


@requires_pg
def test_repository_completes_expired_sessions_idempotently():
    """Repository-level: cleanup returns expired IDs, idempotent on rerun."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("repo")
        sid_a = sid_b = None
        try:
            user = await _seed_user(sub)
            # Two active sessions for this user; make both expired by
            # backdating start_time well past deadline + grace.
            async with factory() as db:
                sid_a = SessionRow(
                    id=_new_test_session_id("sess_exp_a"),
                    user_id=sub,
                    subject="Repo Expired A",
                    goal_minutes=30,
                    status="active",
                    start_time=datetime.now(timezone.utc) - timedelta(hours=2),
                    average_focus=0.0,
                    scores=[],
                )
                sid_b = SessionRow(
                    id=_new_test_session_id("sess_exp_b"),
                    user_id=sub,
                    subject="Repo Expired B",
                    goal_minutes=30,
                    status="active",
                    start_time=datetime.now(timezone.utc) - timedelta(hours=3),
                    average_focus=0.0,
                    scores=[],
                )
                # One active session that is NOT expired yet.
                sid_c = SessionRow(
                    id=_new_test_session_id("sess_exp_c"),
                    user_id=sub,
                    subject="Repo Active C",
                    goal_minutes=30,
                    status="active",
                    start_time=datetime.now(timezone.utc) - timedelta(minutes=5),
                    average_focus=0.0,
                    scores=[],
                )
                db.add_all([sid_a, sid_b, sid_c])
                await db.commit()
                sid_a_id, sid_b_id, sid_c_id = sid_a.id, sid_b.id, sid_c.id

            async with factory() as db:
                completed = await SessionRepository.complete_expired_sessions(db)
                await db.commit()
            assert {sid_a_id, sid_b_id} <= set(completed), completed
            assert sid_c_id not in completed

            async with factory() as db:
                row_a = (await db.execute(select(SessionRow).where(SessionRow.id == sid_a_id))).scalar_one()
                row_b = (await db.execute(select(SessionRow).where(SessionRow.id == sid_b_id))).scalar_one()
                row_c = (await db.execute(select(SessionRow).where(SessionRow.id == sid_c_id))).scalar_one()
            assert row_a.status == "completed" and row_a.end_time is not None
            assert row_b.status == "completed" and row_b.end_time is not None
            assert row_c.status == "active" and row_c.end_time is None

            # Idempotent: second run completes nothing new.
            async with factory() as db:
                again = await SessionRepository.complete_expired_sessions(db)
                await db.commit()
            assert again == [], f"cleanup not idempotent: {again}"
        finally:
            await _cleanup_sessions(factory, [sid_a_id, sid_b_id, sid_c_id])
            await engine.dispose()

    run(scenario())


@requires_pg
def test_expiry_boundary_active_just_before_grace_and_completed_after():
    """Boundary: deadline + grace must pass before expiry; not extended by checks."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("boundary")
        session_ids: List[str] = []
        try:
            grace = _grace_minutes()
            user = await _seed_user(sub)
            plan_id = await _seed_timetable(
                factory, user.id, [_entry(0, "session", "10:00", "10:30", "Boundary Study")]
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context({f"expiry_tok_{sub}": {"sub": sub}}), _http_client() as client:
                # Study session with goal 30 (timetable duration).
                r = await client.post(
                    "/session/start",
                    json={"subject": "Boundary Study", "timetable_entry_id": block["id"]},
                    headers=_auth(f"expiry_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                now = datetime.now(timezone.utc)
                # Case A (not expired): deadline = start + 30m; now = start - 5m
                # -> deadline + grace > now.
                start_a = now - timedelta(minutes=5)
                await _backdate_session_start(factory, sid, start_a)

                # Status checks must not extend the deadline or change timestamps.
                r = await client.get("/session/focus/current", headers=_auth(f"expiry_tok_{sub}"))
                assert r.json()["session_active"] is True
                row = await _get_session_row(factory, sid)
                assert row.start_time == start_a
                assert row.goal_minutes == 30
                assert row.status == "active"

                async with factory() as db:
                    completed = await SessionRepository.complete_expired_sessions(db)
                    await db.commit()
                assert sid not in completed, "session expired before deadline + grace"
                row = await _get_session_row(factory, sid)
                assert row.status == "active"

                # Case B (expired): deadline + grace <= now.
                start_b = now - timedelta(minutes=5 + 30 + grace + 5)
                await _backdate_session_start(factory, sid, start_b)
                async with factory() as db:
                    completed = await SessionRepository.complete_expired_sessions(db)
                    await db.commit()
                assert sid in completed, "session should be expired at deadline + grace"
                row = await _get_session_row(factory, sid)
                assert row.status == "completed"
                assert row.end_time is not None
                # Original timestamps preserved.
                assert row.start_time == start_b
                assert row.goal_minutes == 30
        finally:
            async with factory() as db:
                from app.models.db.daily_study_plan import DailyStudyPlanEntry, DailyStudyPlan

                await db.execute(
                    delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == plan_id)
                )
                await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == plan_id))
                await db.commit()
            await _cleanup_sessions(factory, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_lazy_cleanup_before_session_start_creates_new_session():
    """An expired session no longer blocks a new start: cleanup runs first."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("start")
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_id = await _seed_timetable(
                factory, user.id, [_entry(0, "session", "10:00", "11:30", "Start Expired")]
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context({f"expiry_tok_{sub}": {"sub": sub}}), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "Start Expired", "timetable_entry_id": block["id"]},
                    headers=_auth(f"expiry_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                # Backdate the session so it is expired under the new policy.
                backdated_start = datetime.now(timezone.utc) - timedelta(hours=2)
                await _backdate_session_start(factory, sid, backdated_start)

                # New study start: expired session completed, fresh session created.
                r = await client.post(
                    "/session/start",
                    json={"subject": "New Study", "timetable_entry_id": block["id"]},
                    headers=_auth(f"expiry_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                new_id = r.json()["data"]["session"]["id"]
                session_ids.append(new_id)
                assert new_id != sid

                old_row = await _get_session_row(factory, sid)
                assert old_row.status == "completed"
                assert old_row.end_time is not None
                assert old_row.start_time == backdated_start

                new_row = await _get_session_row(factory, new_id)
                assert new_row.status == "active"
                assert new_row.start_time > datetime.now(timezone.utc) - timedelta(minutes=5)
        finally:
            async with factory() as db:
                from app.models.db.daily_study_plan import DailyStudyPlanEntry, DailyStudyPlan

                await db.execute(
                    delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == plan_id)
                )
                await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == plan_id))
                await db.commit()
            await _cleanup_sessions(factory, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_start_returns_existing_valid_session():
    """Valid existing session is returned for reconciliation (no new session)."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("recon")
        session_ids: List[str] = []
        try:
            await _seed_user(sub)
            async with _patched_auth_context({f"expiry_tok_{sub}": {"sub": sub}}), _http_client() as client:
                r = await client.post(
                    "/session/start", json={"subject": "First"}, headers=_auth(f"expiry_tok_{sub}")
                )
                assert r.status_code == 200, r.text
                first_id = r.json()["data"]["session"]["id"]
                session_ids.append(first_id)

                r = await client.post(
                    "/session/start", json={"subject": "Second"}, headers=_auth(f"expiry_tok_{sub}")
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["id"] == first_id
                assert r.json()["data"]["session"]["status"] == "active"

                r = await client.get("/session/focus/current", headers=_auth(f"expiry_tok_{sub}"))
                assert r.json()["session_active"] is True
                assert r.json()["session_id"] == first_id
        finally:
            await _cleanup_sessions(factory, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_end_completion_is_idempotent():
    """PUT /session/{id}/end: repeated completion is a safe no-op (200).

    Ownership is validated on every call; the session stays completed with
    its original end_time, and repeated completions (automatic expiry or
    extension retries) cannot duplicate or overwrite completion state.
    """

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("idem")
        session_ids: List[str] = []
        try:
            await _seed_user(sub)
            async with _patched_auth_context({f"expiry_tok_{sub}": {"sub": sub}}), _http_client() as client:
                r = await client.post(
                    "/session/start", json={"subject": "Idempotent End"}, headers=_auth(f"expiry_tok_{sub}")
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                r = await client.put(
                    f"/session/{sid}/end",
                    json={"average_focus": 90.0, "scores": [90.0]},
                    headers=_auth(f"expiry_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["status"] == "completed"
                row = await _get_session_row(factory, sid)
                first_end_time = row.end_time
                assert first_end_time is not None

                # Repeated completion: idempotent — still 200, still completed,
                # original end_time preserved (not extended).
                r = await client.put(
                    f"/session/{sid}/end",
                    json={"average_focus": 95.0, "scores": [95.0]},
                    headers=_auth(f"expiry_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["status"] == "completed"
                row = await _get_session_row(factory, sid)
                assert row.status == "completed"
                assert row.end_time == first_end_time
        finally:
            await _cleanup_sessions(factory, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_concurrent_starts_produce_single_active_session_db_invariant():
    """DB invariant: concurrent starts cannot create duplicate active sessions."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("conc")
        session_ids: List[str] = []
        try:
            await _seed_user(sub)
            async with _patched_auth_context({f"expiry_tok_{sub}": {"sub": sub}}), _http_client() as client:
                async def one_start():
                    return await client.post(
                        "/session/start",
                        json={"subject": "Concurrent Generic"},
                        headers=_auth(f"expiry_tok_{sub}"),
                    )

                responses = await asyncio.gather(*[one_start() for _ in range(5)])
                for r in responses:
                    assert r.status_code == 200, r.text
                    session_ids.append(r.json()["data"]["session"]["id"])
                assert len(set(session_ids)) == 1, f"concurrent starts created duplicates: {session_ids}"

                # DB-level invariant: at most one active session for the user.
                async with factory() as db:
                    count = (
                        await db.execute(
                            select(SessionRow)
                            .where(SessionRow.user_id == sub, SessionRow.status == "active")
                        )
                    ).scalars().all()
                assert len(count) == 1
                assert count[0].id == session_ids[0]
        finally:
            await _cleanup_sessions(factory, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_grace_period_is_configurable():
    """Grace period shifts the expiry boundary; default is 15 minutes."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("grace")
        session_ids: List[str] = []
        settings = get_settings()
        original_grace = settings.session_expiry_grace_minutes
        try:
            await _seed_user(sub)
            async with factory() as db:
                sid_g = SessionRow(
                    id=_new_test_session_id("sess_grace_g"),
                    user_id=sub,
                    subject="Grace Boundary",
                    goal_minutes=60,
                    status="active",
                    start_time=datetime.now(timezone.utc) - timedelta(minutes=80),
                    average_focus=0.0,
                    scores=[],
                )
                db.add(sid_g)
                await db.commit()
                sid_g_id = sid_g.id
            session_ids.append(sid_g_id)
            # start = now - 80m; planned = 60m; deadline = now - 20m.
            # With grace 15: deadline + grace = now - 5m -> expired.
            # With grace 60: deadline + grace = now + 40m -> active.
            settings.session_expiry_grace_minutes = 15
            async with factory() as db:
                completed = await SessionRepository.complete_expired_sessions(db)
                await db.commit()
            assert sid_g_id in completed

            # Re-create and verify the longer grace keeps it active.
            async with factory() as db:
                sid_h = SessionRow(
                    id=_new_test_session_id("sess_grace_h"),
                    user_id=sub,
                    subject="Grace Boundary 2",
                    goal_minutes=60,
                    status="active",
                    start_time=datetime.now(timezone.utc) - timedelta(minutes=80),
                    average_focus=0.0,
                    scores=[],
                )
                db.add(sid_h)
                await db.commit()
                sid_h_id = sid_h.id
            session_ids.append(sid_h_id)
            settings.session_expiry_grace_minutes = 60
            async with factory() as db:
                completed = await SessionRepository.complete_expired_sessions(db)
                await db.commit()
            assert sid_h_id not in completed
            row = await _get_session_row(factory, sid_h_id)
            assert row.status == "active"
        finally:
            settings.session_expiry_grace_minutes = original_grace
            await _cleanup_sessions(factory, session_ids)
            await engine.dispose()

    run(scenario())
