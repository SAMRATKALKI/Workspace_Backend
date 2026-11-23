"""Active-session reconciliation & conflict hardening (real PostgreSQL).

Covers the WorkSpace active-session conflict fix:

- GET /session/focus/current returns the user's active study session
  (flat FocusSessionResponse shape: session_active, session_id, subject).
- Stale active sessions (deadline passed) are completed via the correct
  backend lifecycle transition when focus/current is reconciled, and no
  longer block new study starts.
- Valid active sessions are returned for extension reconciliation on study
  starts (reconciled instead of rejected) and are visible through
  focus/current.
- Another user's active session does not block (ownership isolation).
- Concurrent study starts produce exactly one active session
  (per-user advisory lock serializes check-then-insert).
- A generic (non-study) start remains possible after the stale session is
  expired.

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
from app.services.study_plan_service import StudyPlanService  # noqa: E402
from app.services.user_service import UserService  # noqa: E402
from app.repositories.study_plan_repository import (  # noqa: E402
    PERSISTENT_TIMETABLE_SENTINEL_DATE,
)

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
SUBJECT_PREFIX = "RECON_"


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
                        await conn.execute(__import__("sqlalchemy").text("SELECT 1"))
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
    return f"recon_{tag}_{uuid.uuid4().hex[:8]}_sub"


def _auth(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@asynccontextmanager
async def _clerk_disabled():
    """Local/dev mode: Clerk unconfigured so anonymous guest requests work."""
    settings = get_settings()
    original = settings.clerk_jwks_url
    settings.clerk_jwks_url = None
    try:
        yield
    finally:
        settings.clerk_jwks_url = original


@asynccontextmanager
async def _patched_auth_context(token_map: Dict[str, Dict[str, Any]]):
    """Deterministic Clerk verification boundary for reconciliation tests."""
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
    async with _engine_factory() as factory:
        async with factory() as db:
            return await UserService.get_or_create_internal_user(db, clerk_sub)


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


async def _complete_session(client, session_id: str) -> None:
    r = await client.put(
        f"/session/{session_id}/end",
        json={"average_focus": 90.0, "scores": [90.0], "timeline": [], "sites": []},
    )
    assert r.status_code in (200, 409), r.text


@requires_pg
def test_focus_current_reports_valid_active_session():
    """GET /session/focus/current returns the caller's active study session.

    Under reconciliation semantics, ``POST /session/start`` returns the
    existing valid active session when one is present instead of creating a
    duplicate — so this test asserts focus/current matches the session the
    start call resolved (created or adopted).
    """

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sid: Optional[str] = None
        try:
            async with _clerk_disabled(), _http_client() as client:
                r = await client.post("/session/start", json={"subject": "Focus Recon Test", "goal_minutes": 30})
                assert r.status_code == 200, r.text
                start_session = r.json()["data"]["session"]
                sid = start_session["id"]

                r = await client.get("/session/focus/current")
                assert r.status_code == 200, r.text
                body = r.json()
                assert body["session_active"] is True
                assert body["session_id"] == sid, body
                assert body["subject"] == start_session["subject"], body
                assert body["session_start"]

                await _complete_session(client, sid)
                sid = None
        finally:
            if sid:
                await _cleanup_sessions(factory, [sid])
            await engine.dispose()

    run(scenario())


@requires_pg
def test_stale_active_session_expired_via_focus_current_and_restart_allowed():
    """Stale active sessions are reconciled (completed) and don't block."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("stale")
        token_map = {f"recon_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(factory, user.id, [_entry(0, "session", "10:00", "11:30", "Stale Study Block")])
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "Stale Study", "timetable_entry_id": block["id"]},
                    headers=_auth(f"recon_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                # Backdate the session beyond its effective deadline (goal 30m).
                async with factory() as db:
                    row = (await db.execute(select(SessionRow).where(SessionRow.id == sid))).scalar_one()
                    row.start_time = datetime.now(timezone.utc) - timedelta(hours=2)
                    row.goal_minutes = 30
                    await db.commit()

                # Reconciliation reports no active session.
                r = await client.get("/session/focus/current", headers=_auth(f"recon_tok_{sub}"))
                assert r.status_code == 200, r.text
                assert r.json()["session_active"] is False

                # The stale session was completed via the lifecycle transition
                # (not deleted).
                async with factory() as db:
                    row = (await db.execute(select(SessionRow).where(SessionRow.id == sid))).scalar_one()
                    assert row.status == "completed", row.status
                    assert row.end_time is not None

                # A new study start is allowed now.
                r = await client.post(
                    "/session/start",
                    json={"subject": "New Study", "timetable_entry_id": block["id"]},
                    headers=_auth(f"recon_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                session_ids.append(r.json()["data"]["session"]["id"])
        finally:
            async with factory() as db:
                for sid in session_ids:
                    await db.execute(delete(SessionRow).where(SessionRow.id == sid))
                for pid in plan_ids:
                    from app.models.db.daily_study_plan import DailyStudyPlanEntry, DailyStudyPlan

                    await db.execute(
                        delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid)
                    )
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_other_user_active_session_does_not_block():
    """Ownership isolation: user B isn't blocked by user A's active session."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub_a, sub_b = _new_clerk_sub("a"), _new_clerk_sub("b")
        token_map = {f"recon_tok_{sub_a}": {"sub": sub_a}, f"recon_tok_{sub_b}": {"sub": sub_b}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user_a = await _seed_user(sub_a)
            user_b = await _seed_user(sub_b)
            plan_ids.append(
                await _seed_timetable(factory, user_a.id, [_entry(0, "session", "10:00", "11:30", "A Study Block")])
            )
            plan_ids.append(
                await _seed_timetable(factory, user_b.id, [_entry(0, "session", "10:00", "11:30", "B Study Block")])
            )
            block_a = await _get_first_study_block(factory, user_a.id)
            block_b = await _get_first_study_block(factory, user_b.id)
            assert block_a["id"] != block_b["id"]

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "A Study", "timetable_entry_id": block_a["id"]},
                    headers=_auth(f"recon_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                session_ids.append(r.json()["data"]["session"]["id"])

                # B sees no active session and can start.
                r = await client.get("/session/focus/current", headers=_auth(f"recon_tok_{sub_b}"))
                assert r.status_code == 200
                assert r.json()["session_active"] is False

                r = await client.post(
                    "/session/start",
                    json={"subject": "B Study", "timetable_entry_id": block_b["id"]},
                    headers=_auth(f"recon_tok_{sub_b}"),
                )
                assert r.status_code == 200, r.text
                session_ids.append(r.json()["data"]["session"]["id"])

                # A is still blocked by its own session.
                r = await client.get("/session/focus/current", headers=_auth(f"recon_tok_{sub_a}"))
                assert r.status_code == 200
                assert r.json()["session_active"] is True
        finally:
            await _cleanup_sessions(factory, session_ids)
            async with factory() as db:
                from app.models.db.daily_study_plan import DailyStudyPlanEntry, DailyStudyPlan

                for pid in plan_ids:
                    await db.execute(
                        delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid)
                    )
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_valid_active_study_session_blocks_and_is_visible():
    """A valid active session blocks duplicates (409) and is visible."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("block")
        token_map = {f"recon_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(factory, user.id, [_entry(0, "session", "10:00", "11:30", "Valid Study Block")])
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "Valid Study", "timetable_entry_id": block["id"]},
                    headers=_auth(f"recon_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                session_ids.append(r.json()["data"]["session"]["id"])

                r = await client.get("/session/focus/current", headers=_auth(f"recon_tok_{sub}"))
                assert r.json()["session_active"] is True
                assert r.json()["session_id"] == session_ids[0]

                # A valid existing session is returned for extension
                # reconciliation instead of being rejected as a generic error.
                r = await client.post(
                    "/session/start",
                    json={"subject": "Duplicate", "timetable_entry_id": block["id"]},
                    headers=_auth(f"recon_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["id"] == session_ids[0], r.text
                assert r.json()["data"]["session"]["status"] == "active", r.text
        finally:
            await _cleanup_sessions(factory, session_ids)
            async with factory() as db:
                from app.models.db.daily_study_plan import DailyStudyPlanEntry, DailyStudyPlan

                for pid in plan_ids:
                    await db.execute(
                        delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid)
                    )
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
                await db.commit()
            await engine.dispose()

    run(scenario())


@requires_pg
def test_concurrent_study_starts_produce_single_active_session():
    """Concurrent starts: exactly one active session; loser gets the existing."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("conc")
        token_map = {f"recon_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(factory, user.id, [_entry(0, "session", "10:00", "11:30", "Concurrent Study Block")])
            )
            block = await _get_first_study_block(factory, user.id)

            async def one_start(client):
                return await client.post(
                    "/session/start",
                    json={"subject": "Concurrent Study", "timetable_entry_id": block["id"]},
                    headers=_auth(f"recon_tok_{sub}"),
                )

            async with _patched_auth_context(token_map), _http_client() as client:
                r1, r2 = await asyncio.gather(one_start(client), one_start(client))
                assert r1.status_code == 200, r1.text
                assert r2.status_code == 200, r2.text
                # Both requests resolve to the same active session: the
                # advisory lock serializes the check-then-insert, and the
                # loser receives the winner's valid session.
                returned_ids = {r1.json()["data"]["session"]["id"], r2.json()["data"]["session"]["id"]}
                assert len(returned_ids) == 1, f"concurrent starts returned different sessions: {r1.text} / {r2.text}"
                session_ids.append(r1.json()["data"]["session"]["id"])
                session_ids.extend(await _get_active_session_ids(factory, sub))

                # The active session is visible and unique.
                r = await client.get("/session/focus/current", headers=_auth(f"recon_tok_{sub}"))
                assert r.json()["session_active"] is True
                active_ids = await _get_active_session_ids(factory, sub)
                assert len(active_ids) == 1
                session_ids.append(active_ids[0])
        finally:
            await _cleanup_sessions(factory, session_ids)
            async with factory() as db:
                from app.models.db.daily_study_plan import DailyStudyPlanEntry, DailyStudyPlan

                for pid in plan_ids:
                    await db.execute(
                        delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid)
                    )
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
                await db.commit()
            await engine.dispose()

    run(scenario())


async def _get_active_session_ids(factory, sub) -> List[str]:
    from app.models.db.user import User

    async with factory() as db:
        user = (
            await db.execute(select(User).where(User.clerk_user_id == sub))
        ).scalar_one_or_none()
        if user is None:
            return []
        result = await db.execute(
            select(SessionRow.id).where(
                SessionRow.user_id == user.clerk_user_id, SessionRow.status == "active"
            )
        )
        return list(result.scalars().all())
