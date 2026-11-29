"""Session completion → timetable entry completion (real PostgreSQL).

Covers the "Completed Timetable Entry" integration:

- Completing a study session marks its linked timetable entry completed
  (visible via GET /study-plans/timetable with completed=True).
- The update happens only after successful session completion.
- Duplicate completion requests stay idempotent (entry stays completed,
  no inconsistent states).
- Sessions without a linked timetable entry complete normally without
  touching other entries.
- Completed entries are excluded from the pending timetable response.
- Users cannot complete another user's timetable entry (ownership).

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
from pathlib import Path
from typing import Any, Dict, List, Optional

import httpx
import pytest
from sqlalchemy import delete, select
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
from app.models.db.daily_study_plan import DailyStudyPlan, DailyStudyPlanEntry  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402
from app.repositories.study_plan_repository import PERSISTENT_TIMETABLE_SENTINEL_DATE  # noqa: E402
from app.services.study_plan_service import StudyPlanService  # noqa: E402
from app.services.user_service import UserService  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")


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
                        from sqlalchemy import text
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
    from sqlalchemy import text

    async with factory() as db:
        current_db = (await db.execute(text("SELECT current_database()"))).scalar_one()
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
    return f"comp_{tag}_{uuid.uuid4().hex[:8]}_sub"


def _auth(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@asynccontextmanager
async def _patched_auth_context(token_map: Dict[str, Dict[str, Any]]):
    """Deterministic Clerk verification boundary for completion tests."""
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


async def _timetable_blocks(factory, user_id) -> Dict[str, Any]:
    async with factory() as db:
        timetable = await StudyPlanService.get_timetable_for_extension(db, user_id=user_id)
    return timetable


async def _cleanup(factory, plan_ids, session_ids):
    async with factory() as db:
        for sid in session_ids:
            await db.execute(delete(SessionRow).where(SessionRow.id == sid))
        for pid in plan_ids:
            await db.execute(
                delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid)
            )
            await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
        await db.commit()


async def _complete_session(client, session_id: str, headers: Optional[Dict[str, str]] = None) -> None:
    r = await client.put(
        f"/session/{session_id}/end",
        json={"average_focus": 90.0, "scores": [90.0], "timeline": [], "sites": []},
        headers=headers or {},
    )
    assert r.status_code == 200, r.text


@requires_pg
def test_completing_session_marks_linked_timetable_entry_completed():
    """Session completion marks the linked timetable entry completed."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("marks")
        token_map = {f"comp_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(
                    factory, user.id, [_entry(0, "session", "10:00", "11:30", "Mark Completed Block")]
                )
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "Mark Completed", "timetable_entry_id": block["id"]},
                    headers=_auth(f"comp_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                # Entry not completed before session end.
                tt = await _timetable_blocks(factory, user.id)
                assert tt["study_blocks"][0]["completed"] is False

                await _complete_session(client, sid, headers=_auth(f"comp_tok_{sub}"))
                session_ids.remove(sid)

                # The linked entry is now completed.
                tt = await _timetable_blocks(factory, user.id)
                assert tt["study_blocks"][0]["id"] == block["id"]
                assert tt["study_blocks"][0]["completed"] is True
                assert tt["study_blocks"][0]["completed_at"] is not None
        finally:
            await _cleanup(factory, plan_ids, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_duplicate_completion_is_idempotent():
    """Duplicate completion requests leave the timetable entry completed."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("idempotent")
        token_map = {f"comp_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(
                    factory, user.id, [_entry(0, "session", "10:00", "11:30", "Idempotent Block")]
                )
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "Idempotent", "timetable_entry_id": block["id"]},
                    headers=_auth(f"comp_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                await _complete_session(client, sid, headers=_auth(f"comp_tok_{sub}"))
                # Duplicate completions are safe (idempotent-safe).
                r = await client.put(
                    f"/session/{sid}/end",
                    json={"average_focus": 90.0, "scores": [90.0]},
                    headers=_auth(f"comp_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                r = await client.put(
                    f"/session/{sid}/end",
                    json={"average_focus": 90.0, "scores": [90.0]},
                    headers=_auth(f"comp_tok_{sub}"),
                )
                assert r.status_code == 200, r.text

                tt = await _timetable_blocks(factory, user.id)
                assert tt["study_blocks"][0]["completed"] is True
                session_ids.remove(sid)
        finally:
            await _cleanup(factory, plan_ids, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_session_without_timetable_entry_completes_without_touching_other_entries():
    """Generic sessions complete normally; unrelated entries are untouched."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("generic")
        token_map = {f"comp_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(
                    factory, user.id, [_entry(0, "session", "10:00", "11:30", "Unrelated Block")]
                )
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context(token_map), _http_client() as client:
                # Generic start (no timetable entry linked).
                r = await client.post(
                    "/session/start", json={"subject": "Generic Session"}, headers=_auth(f"comp_tok_{sub}")
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                await _complete_session(client, sid, headers=_auth(f"comp_tok_{sub}"))

                # The unrelated timetable entry is still pending/not completed.
                tt = await _timetable_blocks(factory, user.id)
                assert tt["study_blocks"][0]["id"] == block["id"]
                assert tt["study_blocks"][0]["completed"] is False
        finally:
            await _cleanup(factory, plan_ids, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_completed_entry_excluded_from_pending_timetable_response():
    """GET /study-plans/timetable: completed blocks report completed=True."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("pending")
        token_map = {f"comp_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(
                await _seed_timetable(
                    factory,
                    user.id,
                    [
                        _entry(0, "session", "10:00", "11:30", "Done Block"),
                        _entry(1, "session", "11:45", "13:00", "Pending Block"),
                    ],
                )
            )
            block = await _get_first_study_block(factory, user.id)

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "Done Block", "timetable_entry_id": block["id"]},
                    headers=_auth(f"comp_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)
                await _complete_session(client, sid, headers=_auth(f"comp_tok_{sub}"))
                session_ids.remove(sid)

                r = await client.get("/study-plans/timetable", headers=_auth(f"comp_tok_{sub}"))
                assert r.status_code == 200, r.text
                blocks = r.json()["data"]["study_blocks"]
                assert len(blocks) == 2
                assert blocks[0]["id"] == block["id"]
                assert blocks[0]["completed"] is True, blocks[0]
                assert blocks[1]["completed"] is False
                assert blocks[1]["id"] != block["id"]
        finally:
            await _cleanup(factory, plan_ids, session_ids)
            await engine.dispose()

    run(scenario())


@requires_pg
def test_users_cannot_complete_another_users_timetable_entry():
    """Ownership: user B cannot complete user A's session."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub_a = _new_clerk_sub("own_a")
        sub_b = _new_clerk_sub("own_b")
        token_map = {
            f"comp_tok_{sub_a}": {"sub": sub_a},
            f"comp_tok_{sub_b}": {"sub": sub_b},
        }
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user_a = await _seed_user(sub_a)
            await _seed_user(sub_b)
            plan_ids.append(
                await _seed_timetable(
                    factory, user_a.id, [_entry(0, "session", "10:00", "11:30", "A Block")]
                )
            )

            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.post(
                    "/session/start",
                    json={"subject": "A Block", "timetable_entry_id": (await _get_first_study_block(factory, user_a.id))["id"]},
                    headers=_auth(f"comp_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                # B cannot end A's session.
                r = await client.put(
                    f"/session/{sid}/end",
                    json={"average_focus": 90.0, "scores": [90.0]},
                    headers=_auth(f"comp_tok_{sub_b}"),
                )
                assert r.status_code == 403, r.text
                session_ids.remove(sid)
        finally:
            await _cleanup(factory, plan_ids, session_ids)
            await engine.dispose()

    run(scenario())
