"""Completed timetable entries must stay completed when new blocks are created.

Root cause (bug): `DailyStudyPlanRepository.replace_entries` deletes all
entries of a plan and re-creates them with the DB default `completed=False` —
so when the user creates a new study block (POST/PATCH /study-plans/daily),
previously completed entries reappear as pending.

Coverage:
- `replace_entries` preserves existing entries' completion flags (position-based).
- API flow: complete Study Block A via session end → create Study Block B →
  the timetable response shows A completed, B pending.
- PATCH /study-plans/daily/{id} does not reset completed entries.
- Popup refresh (GET /study-plans/timetable) shows completed entries as
  completed (backend is source of truth).

Safety:
- Uses the dedicated test database (workspace_test); fails closed if the
  runtime DB identity is not exactly that.
- Creates/cleans up only records for uniquely identifiable test users/subs.
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from contextlib import asynccontextmanager
from datetime import date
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
from app.repositories.study_plan_repository import (  # noqa: E402
    PERSISTENT_TIMETABLE_SENTINEL_DATE,
    DailyStudyPlanRepository,
)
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
    return f"stb_{tag}_{uuid.uuid4().hex[:8]}_sub"


def _auth(token: str) -> Dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@asynccontextmanager
async def _patched_auth_context(token_map: Dict[str, Dict[str, Any]]):
    """Deterministic Clerk verification boundary for completed-entry tests."""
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


async def _cleanup(factory, plan_ids: List[Any], session_ids: List[str]):
    from app.models.db.session import Session as SessionRow

    async with factory() as db:
        for sid in session_ids:
            await db.execute(delete(SessionRow).where(SessionRow.id == sid))
        for pid in plan_ids:
            await db.execute(
                delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid)
            )
            await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
        await db.commit()


@requires_pg
def test_replace_entries_preserves_completion_flags():
    """replace_entries: existing entries keep completed/completed_at by position."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("repo")
        plan_ids: List[Any] = []
        try:
            user = await _seed_user(sub)
            async with factory() as db:
                plan = await StudyPlanService.create_daily_plan(
                    db,
                    user_id=user.id,
                    plan_date=PERSISTENT_TIMETABLE_SENTINEL_DATE,
                    template_id=None,
                    entries=[_entry(0, "session", "10:00", "11:30", "Block A"), _entry(1, "session", "11:45", "13:00", "Block B")],
                )
                await db.commit()
                plan_ids.append(plan["id"])
                loaded = await DailyStudyPlanRepository.get_by_id(db, uuid.UUID(plan["id"]))
                entries = sorted(loaded.entries, key=lambda e: e.position)
                assert len(entries) == 2
                block_a = entries[0]
                await DailyStudyPlanRepository.mark_study_block_completed(db, block_a.id)
                await db.commit()

                # Replace: same A + B plus a new C appended at the end.
                await DailyStudyPlanRepository.replace_entries(
                    db,
                    loaded,
                    [
                        {"entry_type": "session", "start_time": "10:00", "end_time": "11:30", "cells": {}, "position": 0},
                        {"entry_type": "session", "start_time": "11:45", "end_time": "13:00", "cells": {}, "position": 1},
                        {"entry_type": "session", "start_time": "13:30", "end_time": "15:00", "cells": {"work": {"value": "Block C"}}, "position": 2},
                    ],
                )
                await db.commit()
                from sqlalchemy import select as _select

                res = await db.execute(
                    _select(DailyStudyPlanEntry)
                    .where(DailyStudyPlanEntry.daily_plan_id == uuid.UUID(plan["id"]))
                    .order_by(DailyStudyPlanEntry.position)
                )
                refreshed_entries = list(res.scalars().all())
                assert len(refreshed_entries) == 3
                # Study Block A: preserved as completed.
                assert refreshed_entries[0].completed is True
                assert refreshed_entries[0].completed_at is not None
                # Study Block B + new Study Block C: pending.
                assert refreshed_entries[1].completed is False
                assert refreshed_entries[2].completed is False
        finally:
            await _cleanup(factory, plan_ids, [])
            await engine.dispose()

    run(scenario())


@requires_pg
def test_completed_entry_stays_completed_after_new_study_block_created():
    """API flow: session end → PATCH timetable → completed entry stays completed."""

    async def scenario():
        engine, factory = _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("stability")
        token_map = {f"stb_tok_{sub}": {"sub": sub}}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user = await _seed_user(sub)
            async with factory() as db:
                plan = await StudyPlanService.create_daily_plan(
                    db,
                    user_id=user.id,
                    plan_date=PERSISTENT_TIMETABLE_SENTINEL_DATE,
                    template_id=None,
                    entries=[_entry(0, "session", "10:00", "11:30", "Block A"), _entry(1, "session", "11:45", "13:00", "Block B")],
                )
                await db.commit()
                plan_ids.append(plan["id"])
                loaded = await DailyStudyPlanRepository.get_by_id(db, uuid.UUID(plan["id"]))
                block_a_id = str(sorted(loaded.entries, key=lambda e: e.position)[0].id)

            async with _patched_auth_context(token_map), _http_client() as client:
                # Start a study session on Block A.
                r = await client.post(
                    "/session/start",
                    json={"subject": "Block A", "timetable_entry_id": block_a_id},
                    headers=_auth(f"stb_tok_{sub}"),
                )
                assert r.status_code == 200, r.text
                sid = r.json()["data"]["session"]["id"]
                session_ids.append(sid)

                # Complete the session → Block A completed.
                r = await client.put(
                    f"/session/{sid}/end",
                    json={"average_focus": 90.0, "scores": [90.0]},
                    headers=_auth(f"stb_tok_{sub}"),
                )
                assert r.status_code == 200, r.text

                # User creates Study Block B via PATCH /study-plans/daily/{id}
                r = await client.patch(
                    f"/study-plans/daily/{plan['id']}",
                    json={
                        "entries": [
                            {"entry_type": "session", "start_time": "10:00", "end_time": "11:30", "cells": {"work": {"value": "Block A"}}, "position": 0},
                            {"entry_type": "session", "start_time": "11:45", "end_time": "13:00", "cells": {"work": {"value": "Block B"}}, "position": 1},
                        ]
                    },
                    headers=_auth(f"stb_tok_{sub}"),
                )
                assert r.status_code == 200, r.text

                # Backend is source of truth: timetable shows A completed, B pending.
                r = await client.get("/study-plans/timetable", headers=_auth(f"stb_tok_{sub}"))
                assert r.status_code == 200, r.text
                blocks = r.json()["data"]["study_blocks"]
                assert len(blocks) == 2
                assert blocks[0]["subject"] == "Block A"
                assert blocks[0]["completed"] is True, blocks[0]
                assert blocks[1]["subject"] == "Block B"
                assert blocks[1]["completed"] is False
        finally:
            await _cleanup(factory, plan_ids, session_ids)
            await engine.dispose()

    run(scenario())
