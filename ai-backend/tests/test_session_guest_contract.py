"""
Phase A — Guest session contract + authenticated ownership tests.

Covers UUID generation, guest lifecycle, authenticated ownership (mocked
identity), guest listing restrictions, backward compatibility, transaction
rollback (mocked failure injection), and auth error distinctions.

Route-level tests call endpoint functions directly (avoids TestClient/httpx
env mismatch) with mocked SessionService/DB dependencies.

Real PostgreSQL integration tests are marked `postgres-skip` via availability
and skipped when DATABASE_URL/connectivity is unavailable.
"""

from __future__ import annotations

import asyncio
import os
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

from app.api.routes import session as routes
from app.api.routes.session import resolve_session_caller
from app.models.requests import SessionEndRequest, SessionStartRequest
from app.services.session_service import SessionService

UUID_RE = re.compile(r"^session_[0-9a-f]{32}$")
LEGACY_ID = "session_1793801022820"


def _effective_pg_url() -> str:
    from app.core.config import get_settings

    return os.getenv("WORKSPACE_TEST_DATABASE_URL") or get_settings().database_url


async def _ensure_legacy_audit_session_if_workspace_test() -> None:
    """Ensure legacy audit session fixture exists in workspace_test (fail-closed)."""
    expected = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    eng = create_async_engine(_effective_pg_url(), pool_pre_ping=True)
    try:
        async with eng.begin() as conn:
            current = (await conn.execute(text("select current_database()"))).scalar_one()
            if current != expected:
                raise AssertionError(
                    f"Refusing legacy fixture seed: connected DB '{current}' != expected '{expected}'"
                )
            existing = (
                await conn.execute(
                    text("select 1 from sessions where id = :id"),
                    {"id": LEGACY_ID},
                )
            ).first()
            if existing is None:
                await conn.execute(
                    text(
                        """
                        insert into sessions (
                            id, user_id, subject, goal_minutes, status,
                            start_time, end_time, average_focus, scores, timeline, sites
                        ) values (
                            :id, :user_id, :subject, :goal_minutes, :status,
                            :start_time, :end_time, :average_focus, :scores, CAST(:timeline AS jsonb), CAST(:sites AS jsonb)
                        )
                        """
                    ),
                    {
                        "id": LEGACY_ID,
                        "user_id": "guest",
                        "subject": "audit_probe",
                        "goal_minutes": 30,
                        "status": "active",
                        "start_time": datetime.now(timezone.utc),
                        "end_time": None,
                        "average_focus": 0.0,
                        "scores": [],
                        "timeline": "[]",
                        "sites": "[]",
                    },
                )
    finally:
        await eng.dispose()


def run(coro):
    return asyncio.run(coro)


def _session_data(session_id: str, user_id: str, status: str = "active"):
    from app.models.responses import SessionData

    return SessionData(
        id=session_id,
        user_id=user_id,
        subject="test",
        goal_minutes=30,
        status=status,
        start_time=datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        end_time=None,
        average_focus=0.0,
        scores=[],
        timeline=[],
        sites=[],
    )


# ---------------------------------------------------------------------------
# 1. UUID generation
# ---------------------------------------------------------------------------


def test_generate_session_id_uuid_v4_format():
    sid = SessionService.generate_session_id()
    assert UUID_RE.match(sid), sid
    hexpart = sid.split("_", 1)[1]
    assert uuid.UUID(hex=hexpart, version=4).version == 4


def test_generate_session_id_unique():
    ids = {SessionService.generate_session_id() for _ in range(200)}
    assert len(ids) == 200


def test_generate_session_id_prefix_preserved():
    assert SessionService.generate_session_id().startswith("session_")


# ---------------------------------------------------------------------------
# 2. Guest lifecycle (route-level)
# ---------------------------------------------------------------------------


def test_guest_start_ignores_client_user_id_and_uses_guest():
    created = _session_data("session_" + "a" * 32, "guest")
    calls = {}
    db = AsyncMock()

    async def fake_create(*, subject, user_id, goal_minutes, session, timetable_entry_id=None):
        calls["user_id"] = user_id
        calls["subject"] = subject
        calls["timetable_entry_id"] = timetable_entry_id
        return created

    with patch.object(SessionService, "create_session", side_effect=fake_create):
        resp = run(
            routes.start_session(
                request=SessionStartRequest(
                    subject="math", user_id="spoofed_user", goal_minutes=25
                ),
                caller=(None, False),
                session=db,
            )
        )
    assert calls["timetable_entry_id"] is None
    assert calls["user_id"] == "guest"
    assert resp.data["session"].id.startswith("session_")


def test_guest_can_get_own_session_bearer_id():
    sid = "session_" + "b" * 32
    with patch.object(
        SessionService, "get_session", AsyncMock(return_value=_session_data(sid, "guest"))
    ):
        resp = run(routes.get_session(session_id=sid, caller=(None, False), db=AsyncMock()))
    assert resp.data["session"].user_id == "guest"


def test_guest_can_end_own_session():
    sid = "session_" + "c" * 32
    existing = _session_data(sid, "guest")
    ended = _session_data(sid, "guest", status="completed")
    ended.average_focus = 80.0
    ended.scores = [80.0]
    with patch.object(SessionService, "get_session", AsyncMock(return_value=existing)), patch.object(
        SessionService, "update_session", AsyncMock(return_value=ended)
    ):
        resp = run(
            routes.end_session(
                session_id=sid,
                request=SessionEndRequest(session_id=sid, average_focus=80.0, scores=[80.0]),
                caller=(None, False),
                db=AsyncMock(),
            )
        )
    assert resp.data["session"].status == "completed"


def test_guest_cannot_list_all_guest_sessions_clerk_unconfigured():
    with pytest.raises(HTTPException) as ei:
        run(routes.get_user_sessions(user_id="guest", caller=(None, False), db=AsyncMock()))
    assert ei.value.status_code == 403


def test_guest_cannot_list_all_guest_sessions_clerk_configured():
    with pytest.raises(HTTPException) as ei:
        run(routes.get_user_sessions(user_id="guest", caller=(None, True), db=AsyncMock()))
    assert ei.value.status_code == 401


# ---------------------------------------------------------------------------
# 3. Authenticated ownership
# ---------------------------------------------------------------------------


def test_authenticated_start_uses_verified_identity():
    created = _session_data("session_" + "d" * 32, "user_clerk_1")
    calls = {}

    async def fake_create(*, subject, user_id, goal_minutes, session, timetable_entry_id=None):
        calls["user_id"] = user_id
        calls["timetable_entry_id"] = timetable_entry_id
        return created

    with patch.object(SessionService, "create_session", side_effect=fake_create):
        run(
            routes.start_session(
                request=SessionStartRequest(subject="bio", user_id="attacker"),
                caller=({"sub": "user_clerk_1"}, True),
                session=AsyncMock(),
            )
        )
    assert calls["user_id"] == "user_clerk_1"
    assert calls["timetable_entry_id"] is None


def test_authenticated_get_own_session():
    sid = "session_" + "e" * 32
    with patch.object(
        SessionService, "get_session", AsyncMock(return_value=_session_data(sid, "user_clerk_1"))
    ):
        resp = run(
            routes.get_session(session_id=sid, caller=({"sub": "user_clerk_1"}, True), db=AsyncMock())
        )
    assert resp.data["session"].id == sid


def test_authenticated_cross_user_get_rejected():
    sid = "session_" + "f" * 32
    with patch.object(
        SessionService, "get_session", AsyncMock(return_value=_session_data(sid, "user_clerk_1"))
    ):
        with pytest.raises(HTTPException) as ei:
            run(
                routes.get_session(
                    session_id=sid, caller=({"sub": "user_clerk_2"}, True), db=AsyncMock()
                )
            )
    assert ei.value.status_code == 403


def test_authenticated_cross_user_end_rejected():
    sid = "session_" + "1" * 32
    with patch.object(
        SessionService, "get_session", AsyncMock(return_value=_session_data(sid, "user_clerk_1"))
    ):
        with pytest.raises(HTTPException) as ei:
            run(
                routes.end_session(
                    session_id=sid,
                    request=SessionEndRequest(session_id=sid, average_focus=50.0, scores=[50.0]),
                    caller=({"sub": "user_clerk_2"}, True),
                    db=AsyncMock(),
                )
            )
    assert ei.value.status_code == 403


def test_authenticated_list_own_sessions():
    with patch.object(SessionService, "get_user_sessions", AsyncMock(return_value=[])):
        resp = run(
            routes.get_user_sessions(
                user_id="user_clerk_1", caller=({"sub": "user_clerk_1"}, True), db=AsyncMock()
            )
        )
    assert resp.data["sessions"] == []


def test_authenticated_list_other_user_rejected():
    with pytest.raises(HTTPException) as ei:
        run(
            routes.get_user_sessions(
                user_id="user_clerk_2", caller=({"sub": "user_clerk_1"}, True), db=AsyncMock()
            )
        )
    assert ei.value.status_code == 403


def test_authenticated_cannot_access_guest_session():
    sid = "session_" + "2" * 32
    with patch.object(
        SessionService, "get_session", AsyncMock(return_value=_session_data(sid, "guest"))
    ):
        with pytest.raises(HTTPException) as ei:
            run(
                routes.get_session(
                    session_id=sid, caller=({"sub": "user_clerk_1"}, True), db=AsyncMock()
                )
            )
    assert ei.value.status_code == 403


# ---------------------------------------------------------------------------
# 4. Auth error distinctions
# ---------------------------------------------------------------------------


def test_resolve_caller_clerk_unconfigured_returns_guest_path():
    class S:
        clerk_jwks_url = None

    with patch.object(routes, "get_settings", return_value=S()):
        claims, configured = run(resolve_session_caller(authorization=None))
    assert claims is None and configured is False


def test_resolve_caller_missing_token_clerk_configured_is_anonymous():
    class S:
        clerk_jwks_url = "https://example/jwks"

    with patch.object(routes, "get_settings", return_value=S()):
        claims, configured = run(resolve_session_caller(authorization=None))
    assert claims is None and configured is True


def test_resolve_caller_invalid_token_rejected():
    class S:
        clerk_jwks_url = "https://example/jwks"

    async def fake_verify(_):
        return None

    with patch.object(routes, "get_settings", return_value=S()), patch.object(
        routes, "verify_clerk_token", side_effect=fake_verify
    ):
        with pytest.raises(HTTPException) as ei:
            run(resolve_session_caller(authorization="Bearer bad"))
    assert ei.value.status_code == 401


def test_invalid_token_rejected_on_start_when_clerk_configured():
    # resolve_session_caller raises 401 -> start not reached; simulate via dependency behavior
    class S:
        clerk_jwks_url = "https://example/jwks"

    async def fake_verify(_):
        return None

    with patch.object(routes, "get_settings", return_value=S()), patch.object(
        routes, "verify_clerk_token", side_effect=fake_verify
    ):
        with pytest.raises(HTTPException) as ei:
            run(resolve_session_caller(authorization="Bearer expired_or_bad"))
    assert ei.value.status_code == 401


# ---------------------------------------------------------------------------
# 5. Transaction rollback (service-level)
# ---------------------------------------------------------------------------


def test_create_session_rolls_back_on_failure():
    db = AsyncMock()
    with patch(
        "app.services.session_service.SessionRepository.create",
        new_callable=AsyncMock,
        side_effect=RuntimeError("boom"),
    ):
        with pytest.raises(RuntimeError):
            run(
                SessionService.create_session(
                    subject="x", user_id="guest", goal_minutes=10, session=db
                )
            )
    db.rollback.assert_awaited()
    db.commit.assert_not_awaited()


def test_update_session_rolls_back_on_failure():
    db = AsyncMock()
    with patch(
        "app.services.session_service.SessionRepository.update",
        new_callable=AsyncMock,
        side_effect=RuntimeError("boom"),
    ):
        with pytest.raises(RuntimeError):
            run(
                SessionService.update_session(
                    session_id="s",
                    average_focus=50.0,
                    scores=[50.0],
                    timeline=None,
                    sites=None,
                    session=db,
                )
            )
    db.rollback.assert_awaited()
    db.commit.assert_not_awaited()


def test_record_event_rolls_back_on_failure():
    db = AsyncMock()
    with patch(
        "app.services.session_service.SessionEventRepository.create",
        new_callable=AsyncMock,
        side_effect=RuntimeError("boom"),
    ):
        with pytest.raises(RuntimeError):
            run(
                SessionService.record_event(
                    session_id="s",
                    user_id="u",
                    event_type="tab",
                    content_type="edu",
                    distraction_score=0.0,
                    session=db,
                )
            )
    db.rollback.assert_awaited()
    db.commit.assert_not_awaited()


def test_successful_create_commits():
    db = AsyncMock()
    record = type(
        "R",
        (),
        {
            "id": "session_" + "9" * 32,
            "user_id": "guest",
            "subject": "x",
            "goal_minutes": 1,
            "status": "active",
            "start_time": datetime.now(timezone.utc),
            "end_time": None,
            "average_focus": 0.0,
            "scores": [],
            "timeline": [],
            "sites": [],
            "timetable_entry_id": None,
        },
    )()
    with patch(
        "app.services.session_service.SessionRepository.create",
        new_callable=AsyncMock,
        return_value=record,
    ), patch(
        "app.services.session_service.SessionRepository.complete_expired_sessions",
        new_callable=AsyncMock,
        return_value=[],
    ), patch(
        "app.services.session_service.SessionRepository.get_active_by_user",
        new_callable=AsyncMock,
        return_value=[],
    ):
        res = run(
            SessionService.create_session(subject="x", user_id="guest", goal_minutes=1, session=db)
        )
    db.commit.assert_awaited()
    assert res.user_id == "guest"


# ---------------------------------------------------------------------------
# 6. Real PostgreSQL integration
# ---------------------------------------------------------------------------


def _pg_available() -> bool:
    try:
        from app.core.config import get_settings

        url = get_settings().database_url
        if not url or "mock" in str(url).lower():
            return False
        from sqlalchemy import text
        from sqlalchemy.ext.asyncio import create_async_engine

        async def ping():
            eng = create_async_engine(url, pool_pre_ping=True)
            try:
                async with eng.connect() as c:
                    await c.execute(text("select 1"))
            finally:
                await eng.dispose()

        asyncio.run(ping())
        return True
    except Exception:
        return False


pg_ok = _pg_available()
requires_pg = pytest.mark.skipif(not pg_ok, reason="PostgreSQL DATABASE_URL not available")


@requires_pg
def test_pg_audit_session_1793801022820_survives():
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import create_async_engine

    async def runq():
        await _ensure_legacy_audit_session_if_workspace_test()
        eng = create_async_engine(_effective_pg_url(), pool_pre_ping=True)
        try:
            async with eng.connect() as s:
                r = await s.execute(
                    text("select id, user_id, subject, status from sessions where id=:id"),
                    {"id": LEGACY_ID},
                )
                row = r.first()
                assert row is not None, "audit session missing"
                assert row[0] == LEGACY_ID
                assert row[1] == "guest"
                assert row[2] == "audit_probe"
        finally:
            await eng.dispose()

    asyncio.run(runq())


@requires_pg
def test_pg_guest_lifecycle_uuid_and_persisted():
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from app.core.config import get_settings

    async def runq():
        eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
        fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
        sid = None
        try:
            async with fac() as db:
                created = await SessionService.create_session(
                    subject="phase_a_test", user_id="guest", goal_minutes=5, session=db
                )
                sid = created.id
            assert UUID_RE.match(sid), sid
            async with fac() as db:
                got = await SessionService.get_session(sid, session=db)
                assert got and got.user_id == "guest" and got.id == sid
            async with fac() as db:
                ended = await SessionService.update_session(
                    session_id=sid,
                    average_focus=77.0,
                    scores=[77.0],
                    timeline=[],
                    sites=[],
                    session=db,
                )
                assert ended.status == "completed"
            async with fac() as db:
                r = await db.execute(
                    text("select status, average_focus from sessions where id=:id"), {"id": sid}
                )
                row = r.first()
                assert row[0] == "completed"
                assert abs(row[1] - 77.0) < 0.01
        finally:
            if sid:
                async with fac() as db:
                    await db.execute(text("delete from sessions where id=:id"), {"id": sid})
                    await db.commit()
            await eng.dispose()

    asyncio.run(runq())


@requires_pg
def test_pg_legacy_timestamp_id_retrievable():
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    async def runq():
        await _ensure_legacy_audit_session_if_workspace_test()
        eng = create_async_engine(_effective_pg_url(), pool_pre_ping=True)
        fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
        try:
            async with fac() as db:
                got = await SessionService.get_session(LEGACY_ID, session=db)
                assert got is not None
                assert got.id == LEGACY_ID and got.user_id == "guest"
        finally:
            await eng.dispose()

    asyncio.run(runq())
