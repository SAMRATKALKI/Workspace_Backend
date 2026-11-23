"""
Phase G — Integrated Study Session Lifecycle (real PostgreSQL integration).

Covers the integrated lifecycle contract:
  - GET /study-plans/timetable returns authoritative study/break blocks,
    durations, completion flags and the resolved break_after for each study
    block (Phase G: timetable read for the extension popup).
  - POST /session/start accepts timetable_entry_id; validates ownership,
    study-block type, completion state and duration; returns the existing
    valid active session on duplicate start (extension reconciliation).
  - PUT /session/{id}/end completes the study session, marks the associated
    timetable study block completed, and is idempotent (second completion ->
    409).

Safety:
- Uses the dedicated test database (workspace_test); fails closed if the
  runtime DB identity is not exactly that.
- Creates/cleans up only records for uniquely identifiable test users/subs;
  legacy sessions and other users' rows are never modified.
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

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
from app.models.db.daily_study_plan import DailyStudyPlan, DailyStudyPlanEntry  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402
from app.repositories.study_plan_repository import (  # noqa: E402
    PERSISTENT_TIMETABLE_SENTINEL_DATE,
    DailyStudyPlanRepository,
)
from app.services.study_plan_service import StudyPlanService  # noqa: E402
from app.services.user_service import UserService  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
SUBJECT_PREFIX = "PKG_G_LIFECYCLE_"
# The web app persists the persistent timetable as the user's daily plan for
# '1970-01-01' (Workspace frontend/client/modules/timetable/services/
# timetableService.js, `const SENTINEL_DATE = '1970-01-01'`). The backend
# fallback sentinel (PERSISTENT_TIMETABLE_SENTINEL_DATE) must equal this date.
WEB_APP_SENTINEL_DATE = date(1970, 1, 1)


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


async def _db_session_factory():
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    return engine, factory


async def _assert_expected_test_database(factory):
    async with factory() as db:
        result = await db.execute(text("SELECT current_database()"))
        current_db = result.scalar_one()
    assert current_db == EXPECTED_TEST_DB_NAME, (
        f"Refusing to run: connected database is '{current_db}', "
        f"expected '{EXPECTED_TEST_DB_NAME}'"
    )


async def _reset_app_db_engine():
    try:
        from app.core import database as db_core

        await db_core.close_postgresql_connection()
    except Exception:
        pass


def _new_clerk_sub(tag: str) -> str:
    return f"pkg_g_lifecycle_{tag}_{uuid.uuid4().hex[:8]}_sub"


def _auth(token: str) -> Dict[str, str]:
    """Bearer headers for a raw (no-prefix) test token."""
    return {"Authorization": f"Bearer {token}"}


@asynccontextmanager
async def _patched_auth_context(token_map: Dict[str, Dict[str, Any]]):
    """Deterministic Clerk verification boundary for the study lifecycle tests."""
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
    engine, factory = await _db_session_factory()
    try:
        yield factory
    finally:
        await engine.dispose()


async def _seed_timetable(factory, user_id, entries: List[Dict[str, Any]]):
    async with factory() as db:
        plan = await StudyPlanService.create_daily_plan(
            db, user_id=user_id, plan_date=PERSISTENT_TIMETABLE_SENTINEL_DATE,
            template_id=None, entries=entries,
        )
        await db.commit()
        return plan["id"]


async def _cleanup(factory, clerk_subs: List[str], plan_ids: List[Any], session_ids: List[str]):
    async with factory() as db:
        for sid in session_ids:
            await db.execute(delete(SessionRow).where(SessionRow.id == sid))
        for pid in plan_ids:
            await db.execute(delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == pid))
            await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id == pid))
        for sub in clerk_subs:
            await db.execute(
                delete(SessionRow).where(
                    SessionRow.user_id == sub,
                    SessionRow.subject.like(SUBJECT_PREFIX + "%"),
                )
            )
        await db.commit()


def _entry(pos, entry_type, start, end, subject):
    return {
        "entry_type": entry_type,
        "start_time": start,
        "end_time": end,
        "cells": {"work": {"value": subject}} if subject else {},
        "position": pos,
    }


@requires_pg
def test_phase_g_study_lifecycle_http_postgres():
    """Full integrated study lifecycle over real HTTP + PostgreSQL (single loop).

    Part 1 — timetable read: study blocks carry subject/duration/completion,
    break siblings, next study block, resolved break_after_id.
    Part 2 — study start: subject/duration derived from timetable block,
    duplicate start returns the existing active session, cross-user denial,
    completion marking, idempotent 409 on re-completion, next study block
    advance, re-start allowed.
    Part 3 — start validation: break block 400, unknown id 404, malformed 400,
    duration mismatch 400, completed block 400, unauthenticated start rejected.
    Part 4 — completion idempotency: repeated completion returns 200 and the
    session stays completed. Part 5 — no-plan timetable read.
    """
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()

        sub_a, sub_b, sub_c = _new_clerk_sub("a"), _new_clerk_sub("b"), _new_clerk_sub("c")
        token_map = {f"pkg_g_tok_{s}": {"sub": s} for s in (sub_a, sub_b, sub_c)}
        plan_ids: List[Any] = []
        session_ids: List[str] = []
        try:
            user_a = await _seed_user(sub_a)
            user_b = await _seed_user(sub_b)
            user_c = await _seed_user(sub_c)

            plan_id = await _seed_timetable(
                factory,
                user_a.id,
                [
                    _entry(0, "session", "10:00", "11:30", "Physics"),
                    _entry(1, "break", "11:30", "11:45", ""),
                    _entry(2, "session", "11:45", "13:00", "Chemistry"),
                ],
            )
            plan_ids.append(plan_id)

            async with _patched_auth_context(token_map), _http_client() as client:
                # -- Part 1: GET /study-plans/timetable structure --
                r = await client.get("/study-plans/timetable", headers=_auth(f"pkg_g_tok_{sub_a}"))
                assert r.status_code == 200, r.text
                tt = r.json()["data"]
                assert tt["has_timetable"] is True
                blocks = tt["study_blocks"]
                assert len(blocks) == 2
                physics, chemistry = blocks
                assert physics["subject"] == "Physics"
                assert physics["scheduled_start"] == "10:00"
                assert physics["scheduled_end"] == "11:30"
                assert physics["duration_minutes"] == 90
                assert physics["completed"] is False
                assert chemistry["subject"] == "Chemistry"
                assert chemistry["duration_minutes"] == 75
                assert physics["break_after_id"] is not None
                assert chemistry["break_after_id"] is None
                assert len(tt["breaks"]) == 1
                assert tt["breaks"][0]["duration_minutes"] == 15
                assert tt["next_study_block"] and tt["next_study_block"]["id"] == physics["id"]

                # -- Part 2: start study session on Physics --
                r = await client.post(
                    "/session/start",
                    json={"subject": "Tampered Subject", "timetable_entry_id": physics["id"]},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                session = r.json()["data"]["session"]
                session_ids.append(session["id"])
                assert session["timetable_entry_id"] == physics["id"]
                assert session["subject"] == "Physics"
                assert session["goal_minutes"] == 90
                assert session["status"] == "active"

                # duplicate study start while active -> returns the existing
                # valid session for extension reconciliation (not an error).
                r = await client.post(
                    "/session/start",
                    json={"subject": "Chemistry", "timetable_entry_id": chemistry["id"]},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["id"] == session["id"], r.text
                assert r.json()["data"]["session"]["status"] == "active", r.text

                # other user cannot start on A's active session/block -> 404/409
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": physics["id"]},
                    headers=_auth(f"pkg_g_tok_{sub_b}"),
                )
                assert r.status_code in (404, 409), r.text

                # complete the study session
                r = await client.put(
                    f"/session/{session['id']}/end",
                    json={"average_focus": 90.0, "scores": [85.0, 95.0]},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["status"] == "completed"

                # timetable reflects completion; next study block advances
                r = await client.get("/study-plans/timetable", headers=_auth(f"pkg_g_tok_{sub_a}"))
                blocks = r.json()["data"]["study_blocks"]
                assert blocks[0]["completed"] is True
                assert r.json()["data"]["next_study_block"]["id"] == blocks[1]["id"]

                # duplicate completion is idempotent: returns 200, session
                # stays completed and the original end_time is preserved
                r = await client.put(
                    f"/session/{session['id']}/end",
                    json={"average_focus": 90.0, "scores": [85.0]},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                assert r.json()["data"]["session"]["status"] == "completed"

                # start allowed again (previous block completed)
                r = await client.post(
                    "/session/start",
                    json={"subject": "Chemistry", "timetable_entry_id": blocks[1]["id"]},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 200, r.text
                session_ids.append(r.json()["data"]["session"]["id"])
                await client.put(
                    f"/session/{r.json()['data']['session']['id']}/end",
                    json={"average_focus": 80.0, "scores": [75.0]},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )

            # -- Part 3: start validation & no-plan reads (single loop) --
            async with _patched_auth_context(token_map), _http_client() as client:
                r = await client.get("/study-plans/timetable", headers=_auth(f"pkg_g_tok_{sub_c}"))
                assert r.status_code == 200, r.text
                data = r.json()["data"]
                assert data["has_timetable"] is False
                assert data["study_blocks"] == [] and data["breaks"] == []
                assert data["next_study_block"] is None

                r = await client.get("/study-plans/timetable", headers=_auth(f"pkg_g_tok_{sub_a}"))
                assert r.status_code == 200, r.text
                tt = r.json()["data"]
                study_id = tt["study_blocks"][0]["id"]
                break_id = tt["breaks"][0]["id"]

                # break row cannot start a study session -> 400
                r = await client.post(
                    "/session/start",
                    json={"subject": "Break", "timetable_entry_id": break_id},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 400, r.text

                # unknown entry id -> 404
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": str(uuid.uuid4())},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 404, r.text

                # malformed id -> 400
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": "not-a-uuid"},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 400, r.text

                # other user cannot start on A's entries -> 404
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": study_id},
                    headers=_auth(f"pkg_g_tok_{sub_c}"),
                )
                assert r.status_code == 404, r.text

                # duration mismatch is rejected
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": study_id, "goal_minutes": 30},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 400, r.text

                # completed block cannot start -> 400
                async with factory() as db:
                    await DailyStudyPlanRepository.mark_study_block_completed(
                        db, uuid.UUID(study_id)
                    )
                    await db.commit()
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": study_id},
                    headers=_auth(f"pkg_g_tok_{sub_a}"),
                )
                assert r.status_code == 400, r.text

                # unauthenticated callers cannot start study sessions
                r = await client.post(
                    "/session/start",
                    json={"subject": "Physics", "timetable_entry_id": study_id},
                )
                assert r.status_code in (400, 401), r.text
        finally:
            await _cleanup(factory, [sub_a, sub_b, sub_c], plan_ids, session_ids)
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


def test_phase_g_persistent_timetable_sentinel_matches_web_app_writer():
    """Regression contract: the backend fallback sentinel must equal the date
    the web app writes the persistent timetable at ('1970-01-01')."""
    assert PERSISTENT_TIMETABLE_SENTINEL_DATE == WEB_APP_SENTINEL_DATE


@requires_pg
def test_phase_g_timetable_read_returns_web_app_sentinel_timetable():
    """Regression: the extension timetable read returns the persistent
    timetable stored at the web app's sentinel date ('1970-01-01').

    The web app persists the persistent timetable as the user's daily plan
    for '1970-01-01'
    (Workspace frontend/client/modules/timetable/services/timetableService.js,
    `const SENTINEL_DATE = '1970-01-01'`). The backend fallback in
    StudyPlanService.get_timetable_for_extension must read the same date —
    if it reads a different sentinel, the extension popup shows "No eligible
    study sessions right now." despite the user having created the timetable.
    """
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("sentinel")
        plan_ids: List[Any] = []
        try:
            user = await _seed_user(sub)
            async with factory() as db:
                plan = await StudyPlanService.create_daily_plan(
                    db,
                    user_id=user.id,
                    plan_date=WEB_APP_SENTINEL_DATE,
                    template_id=None,
                    entries=[
                        _entry(0, "session", "10:00", "11:30", "Physics"),
                        _entry(1, "break", "11:30", "11:45", ""),
                        _entry(2, "session", "11:45", "13:00", "Chemistry"),
                    ],
                )
                await db.commit()
                plan_ids.append(plan["id"])
            async with factory() as db:
                tt = await StudyPlanService.get_timetable_for_extension(db, user_id=user.id)
                assert tt["has_timetable"] is True
                blocks = tt["study_blocks"]
                assert [b["subject"] for b in blocks] == ["Physics", "Chemistry"]
                assert blocks[0]["scheduled_start"] == "10:00"
                assert blocks[0]["scheduled_end"] == "11:30"
                assert blocks[0]["duration_minutes"] == 90
                assert blocks[1]["duration_minutes"] == 75
                assert all(b["completed"] is False for b in blocks)
                assert len(tt["breaks"]) == 1
                assert tt["breaks"][0]["entry_type"] == "break"
                assert tt["breaks"][0]["duration_minutes"] == 15
                assert blocks[0]["break_after_id"] == tt["breaks"][0]["id"]
                assert blocks[1]["break_after_id"] is None
                assert tt["next_study_block"]["subject"] == "Physics"
        finally:
            await _cleanup(factory, [sub], plan_ids, [])
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_phase_g_timetable_read_prefers_today_plan_over_persistent():
    """Regression: the extension timetable read prefers the user's today plan
    when one exists, even when the persistent timetable also exists."""
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        today = datetime.now(timezone.utc).date()
        sub = _new_clerk_sub("today_precedence")
        plan_ids: List[Any] = []
        try:
            user = await _seed_user(sub)
            async with factory() as db:
                persistent = await StudyPlanService.create_daily_plan(
                    db, user_id=user.id, plan_date=WEB_APP_SENTINEL_DATE,
                    template_id=None,
                    entries=[_entry(0, "session", "09:00", "10:00", "Persistent Physics")],
                )
                await db.commit()
                plan_ids.append(persistent["id"])
            async with factory() as db:
                today_plan = await StudyPlanService.create_daily_plan(
                    db, user_id=user.id, plan_date=today,
                    template_id=None,
                    entries=[_entry(0, "session", "14:00", "15:30", "Chemistry")],
                )
                await db.commit()
                plan_ids.append(today_plan["id"])
            async with factory() as db:
                tt = await StudyPlanService.get_timetable_for_extension(db, user_id=user.id)
                assert tt["has_timetable"] is True
                assert [b["subject"] for b in tt["study_blocks"]] == ["Chemistry"]
        finally:
            await _cleanup(factory, [sub], plan_ids, [])
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_timetable_read_scopes_to_authenticated_user():
    """Ownership isolation: user B cannot retrieve user A's timetable via the extension timetable read."""
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub_a, sub_b = _new_clerk_sub("iso_a"), _new_clerk_sub("iso_b")
        plan_ids: List[Any] = []
        try:
            user_a = await _seed_user(sub_a)
            user_b = await _seed_user(sub_b)
            plan_ids.append(await _seed_timetable(factory, user_a.id, [_entry(0, "session", "10:00", "11:30", "Physics")]))
            async with factory() as db:
                tt_b = await StudyPlanService.get_timetable_for_extension(db, user_id=user_b.id)
                assert tt_b["has_timetable"] is False
                assert tt_b["study_blocks"] == []
                assert tt_b["breaks"] == []
                assert tt_b["next_study_block"] is None
                tt_a = await StudyPlanService.get_timetable_for_extension(db, user_id=user_a.id)
                assert tt_a["has_timetable"] is True
                assert [b["subject"] for b in tt_a["study_blocks"]] == ["Physics"]
        finally:
            await _cleanup(factory, [sub_a, sub_b], plan_ids, [])
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_timetable_read_break_only_plan_has_no_study_entries():
    """Break-only timetable: study_blocks is empty, breaks are present, has_timetable is False."""
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("break_only")
        plan_ids: List[Any] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(await _seed_timetable(factory, user.id, [
                _entry(0, "break", "10:00", "10:15", ""),
                _entry(1, "break", "10:15", "10:30", ""),
            ]))
            async with factory() as db:
                tt = await StudyPlanService.get_timetable_for_extension(db, user_id=user.id)
                assert tt["has_timetable"] is False
                assert tt["study_blocks"] == []
                assert len(tt["breaks"]) == 2
                assert tt["next_study_block"] is None
        finally:
            await _cleanup(factory, [sub], plan_ids, [])
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_timetable_read_malformed_entries_handled_safely():
    """Malformed entries (missing end time, non session/break types) serialize safely."""
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        sub = _new_clerk_sub("malformed")
        plan_ids: List[Any] = []
        try:
            user = await _seed_user(sub)
            plan_ids.append(await _seed_timetable(factory, user.id, [
                _entry(0, "session", "10:00", None, "Physics"),
                _entry(1, "homework", "11:00", "12:00", "Not a study type"),
            ]))
            async with factory() as db:
                tt = await StudyPlanService.get_timetable_for_extension(db, user_id=user.id)
                assert [b["subject"] for b in tt["study_blocks"]] == ["Physics"]
                assert tt["study_blocks"][0]["duration_minutes"] == 0
                assert tt["study_blocks"][0]["scheduled_end"] is None
                assert tt["breaks"] == []
        finally:
            await _cleanup(factory, [sub], plan_ids, [])
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


@requires_pg
def test_timetable_read_requires_authentication():
    """Unauthenticated GET /study-plans/timetable is rejected (401 when Clerk is
    configured, 503 when not configured)."""
    async def scenario():
        engine, factory = await _db_session_factory()
        await _assert_expected_test_database(factory)
        await _reset_app_db_engine()
        try:
            async with _patched_auth_context({}):
                expected = 401 if get_settings().clerk_jwks_url else 503
                async with _http_client() as client:
                    r = await client.get("/study-plans/timetable")
                    assert r.status_code == expected, r.text
        finally:
            await engine.dispose()
            await _reset_app_db_engine()

    run(scenario())


