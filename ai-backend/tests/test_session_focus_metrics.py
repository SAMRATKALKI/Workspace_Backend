"""
Focus Monitoring — real PostgreSQL integration tests.

Verifies `session_focus_metrics` persistence, idempotent upsert/finalize,
duration consistency, score reproducibility + NULL, ownership from verified
Clerk identity, and app-level consent. NO camera frames are ever accepted.

Safety:
- Uses explicitly configured isolated test database (expected: workspace_test).
- Fails closed if runtime DB identity is not exactly the expected test DB.
- Creates only uniquely identifiable test rows; cleans up only those it created.
- Before mutations verifies `SELECT current_database()`.
"""

from __future__ import annotations

import asyncio
import os
import sys
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Optional

import httpx
import pytest
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

_TEST_DB_URL_OVERRIDE = os.getenv("WORKSPACE_TEST_DATABASE_URL") or os.getenv("DATABASE_URL")
if _TEST_DB_URL_OVERRIDE:
    os.environ["DATABASE_URL"] = _TEST_DB_URL_OVERRIDE

from app.core import database as db_core
from app.core.auth import get_current_user
from app.core.config import get_settings

try:
    get_settings.cache_clear()
except Exception:
    pass
db_core._async_engine = None
db_core._async_session_factory = None

from app.main import app  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402
from app.models.db.session_event import SessionEvent  # noqa: E402
from app.models.db.session_focus_metrics import SessionFocusMetrics  # noqa: E402
from app.models.db.user import User  # noqa: E402
from app.models.db.user_profile import UserProfile  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")

USER_A_SUB = "focus_test_user_a"
USER_B_SUB = "focus_test_user_b"
SUBJECT_PREFIX = "FOCUS_TEST_"


def run(coro):
    # Fresh app DB engine per test: each asyncio.run uses a new event loop.
    db_core._async_engine = None
    db_core._async_session_factory = None

    async def _wrapped():
        try:
            return await coro
        finally:
            try:
                await db_core.close_postgresql_connection()
            except Exception:
                pass

    return asyncio.run(_wrapped())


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
requires_pg = pytest.mark.skipif(not PG_AVAILABLE, reason="PostgreSQL DATABASE_URL not available/reachable")


async def _assert_expected_test_database(factory):
    async with factory() as db:
        result = await db.execute(text("SELECT current_database()"))
        current_db = result.scalar_one()
    assert current_db == EXPECTED_TEST_DB_NAME, (
        f"Refusing to run: connected database is '{current_db}', expected '{EXPECTED_TEST_DB_NAME}'"
    )


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


@asynccontextmanager
async def _auth(sub: Optional[str]):
    if sub is None:
        app.dependency_overrides.pop(get_current_user, None)
    else:
        async def _fake_user():
            return {"sub": sub}
        app.dependency_overrides[get_current_user] = _fake_user
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_current_user, None)


async def _db_factory():
    settings = get_settings()
    engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    factory = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)
    return engine, factory


async def _cleanup(factory, session_ids: Iterable[str], clerk_subs: Iterable[str]):
    async with factory() as db:
        await _assert_expected_test_database(factory)
        ids = [s for s in session_ids if s]
        if ids:
            await db.execute(delete(SessionEvent).where(SessionEvent.session_id.in_(ids)))
            await db.execute(delete(SessionFocusMetrics).where(SessionFocusMetrics.session_id.in_(ids)))
            await db.execute(delete(SessionRow).where(SessionRow.id.in_(ids)))
        subs = [s for s in clerk_subs if s]
        if subs:
            res = await db.execute(select(User.id).where(User.clerk_user_id.in_(subs)))
            user_ids = [row[0] for row in res.all()]
            if user_ids:
                await db.execute(delete(UserProfile).where(UserProfile.user_id.in_(user_ids)))
                await db.execute(delete(User).where(User.id.in_(user_ids)))
        await db.commit()


def _make_session(session_id: str, user_id: str) -> SessionRow:
    return SessionRow(
        id=session_id,
        user_id=user_id,
        subject=SUBJECT_PREFIX + "Math",
        goal_minutes=30,
        status="active",
        start_time=datetime.now(timezone.utc),
        end_time=None,
        average_focus=0.0,
        scores=[],
        timeline=[],
        sites=[],
    )


@requires_pg
def test_focus_metrics_checkpoint_finalize_idempotent_and_consistent():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB, USER_B_SUB])
            async with factory() as db:
                db.add(_make_session(session_id, USER_A_SUB))
                await db.commit()

            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    # ── checkpoint ──
                    payload = {
                        "focused_duration_seconds": 90.0,
                        "away_duration_seconds": 10.0,
                        "unknown_duration_seconds": 5.0,
                        "monitoring_duration_seconds": 105.0,
                    }
                    r = await client.put(f"/session/{session_id}/focus-metrics", json=payload)
                    assert r.status_code == 200, r.text
                    data = r.json()
                    assert data["status"] == "checkpoint"
                    assert data["is_finalized"] is False
                    # score = focused/(focused+away)*100 ; unknown excluded
                    assert data["focus_score"] == 90.0
                    assert data["monitoring_duration_seconds"] == 105.0
                    assert data["focused_duration_seconds"] == 90.0
                    assert data["away_duration_seconds"] == 10.0
                    assert data["unknown_duration_seconds"] == 5.0
                    assert data["session_id"] == session_id
                    assert data["created_at"] and data["updated_at"]

                    # ── repeated checkpoint: no duplicate ──
                    r = await client.put(f"/session/{session_id}/focus-metrics", json=payload)
                    assert r.status_code == 200
                    assert r.json()["id"] == data["id"]

                    # ── finalize ──
                    r = await client.post(f"/session/{session_id}/focus-metrics/finalize", json=payload)
                    assert r.status_code == 200, r.text
                    fin = r.json()
                    assert fin["status"] == "final" and fin["is_finalized"] is True
                    assert fin["id"] == data["id"]
                    assert fin["focus_score"] == 90.0

                    # ── duplicate finalization: no duplicate, converges ──
                    r = await client.post(f"/session/{session_id}/focus-metrics/finalize", json=payload)
                    assert r.status_code == 200
                    assert r.json()["id"] == fin["id"]
                    assert r.json()["status"] == "final"

                    # ── checkpoint after final must NOT downgrade ──
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={
                        "focused_duration_seconds": 1.0, "away_duration_seconds": 1.0, "unknown_duration_seconds": 0.0,
                    })
                    assert r.status_code == 200
                    assert r.json()["status"] == "final"
                    assert r.json()["focus_score"] == 90.0

                    # ── retrieval ──
                    r = await client.get(f"/session/{session_id}/focus-metrics")
                    assert r.status_code == 200 and r.json()["focus_score"] == 90.0

            # exactly one row
            async with factory() as db:
                rows = (await db.execute(select(SessionFocusMetrics).where(SessionFocusMetrics.session_id == session_id))).scalars().all()
                assert len(rows) == 1
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB, USER_B_SUB])
            await engine.dispose()

    run(_go())


@requires_pg
def test_null_score_when_no_valid_observations():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB])
            async with factory() as db:
                db.add(_make_session(session_id, USER_A_SUB))
                await db.commit()
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    # only unknown duration; no focused/away => NULL score, not zero
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={
                        "focused_duration_seconds": 0.0, "away_duration_seconds": 0.0, "unknown_duration_seconds": 12.0,
                    })
                    assert r.status_code == 200, r.text
                    data = r.json()
                    assert data["focus_score"] is None
                    assert data["unknown_duration_seconds"] == 12.0
                    assert data["monitoring_duration_seconds"] == 12.0
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB])
            await engine.dispose()

    run(_go())


@requires_pg
def test_rejects_inconsistent_durations_and_invalid_values():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB])
            async with factory() as db:
                db.add(_make_session(session_id, USER_A_SUB))
                await db.commit()
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    base = {"focused_duration_seconds": 10.0, "away_duration_seconds": 5.0, "unknown_duration_seconds": 5.0}
                    # monitoring total mismatch
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={**base, "monitoring_duration_seconds": 999.0})
                    assert r.status_code == 422, r.text
                    # negative duration
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={**base, "focused_duration_seconds": -1.0})
                    assert r.status_code == 422
                    # NaN / Infinity
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={**base, "away_duration_seconds": float("nan")})
                    assert r.status_code in (422, 400)
                    # invalid score (out of range)
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={**base, "focus_score": 150.0})
                    assert r.status_code == 422
                    # non-reproducible score
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={**base, "focus_score": 12.0})
                    assert r.status_code == 422
                    # score present but no valid duration
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={
                        "focused_duration_seconds": 0.0, "away_duration_seconds": 0.0, "unknown_duration_seconds": 3.0, "focus_score": 0.0,
                    })
                    assert r.status_code == 422
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB])
            await engine.dispose()

    run(_go())


@requires_pg
def test_ownership_and_auth():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB, USER_B_SUB])
            async with factory() as db:
                db.add(_make_session(session_id, USER_A_SUB))
                await db.commit()
            payload = {"focused_duration_seconds": 1.0, "away_duration_seconds": 1.0, "unknown_duration_seconds": 0.0}
            # owner ok
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    r = await client.put(f"/session/{session_id}/focus-metrics", json=payload)
                    assert r.status_code == 200, r.text
            # other user forbidden -> 404 (no existence leak); cannot read
            async with _auth(USER_B_SUB):
                async with _http_client() as client:
                    r = await client.put(f"/session/{session_id}/focus-metrics", json=payload)
                    assert r.status_code == 404
                    r = await client.get(f"/session/{session_id}/focus-metrics")
                    assert r.status_code == 404
            # no auth -> rejected
            app.dependency_overrides.pop(get_current_user, None)
            async with _http_client() as client:
                r = await client.put(f"/session/{session_id}/focus-metrics", json=payload)
                assert r.status_code in (401, 503)
            # client-supplied user id in body is ignored (no such field; still owner-checked)
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={**payload, "user_id": USER_B_SUB})
                    assert r.status_code == 200  # extra field ignored; ownership from token
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB, USER_B_SUB])
            await engine.dispose()

    run(_go())


@requires_pg
def test_focus_monitoring_consent_persistence():
    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [], [USER_A_SUB])
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    # default false
                    r = await client.get("/profile/focus-monitoring")
                    assert r.status_code == 200, r.text
                    assert r.json()["consent"] is False
                    # enable
                    r = await client.put("/profile/focus-monitoring", json={"consent": True})
                    assert r.status_code == 200 and r.json()["consent"] is True
                    assert r.json()["consent_at"]
                    r = await client.get("/profile/focus-monitoring")
                    assert r.json()["consent"] is True
                    # disable
                    r = await client.put("/profile/focus-monitoring", json={"consent": False})
                    assert r.json()["consent"] is False
                    r = await client.get("/profile/focus-monitoring")
                    assert r.json()["consent"] is False
        finally:
            await _cleanup(factory, [], [USER_A_SUB])
            await engine.dispose()

    run(_go())


@requires_pg
def test_focus_score_cap_95():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB])
            async with factory() as db:
                db.add(_make_session(session_id, USER_A_SUB)); await db.commit()
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    # perfect camera -> raw 100 -> hard cap 95
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={
                        "focused_duration_seconds": 60.0, "away_duration_seconds": 0.0, "unknown_duration_seconds": 0.0,
                    })
                    assert r.status_code == 200, r.text
                    assert r.json()["focus_score"] == 95.0
                    assert r.json()["camera_focus_score"] == 95.0 or r.json()["camera_focus_score"] == 100.0
                    # never above 95; NULL preserved
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB]); await engine.dispose()
    run(_go())


@requires_pg
def test_browser_distraction_reduces_score_and_dedups():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB])
            async with factory() as db:
                db.add(_make_session(session_id, USER_A_SUB)); await db.commit()
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    # camera score 50
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={
                        "focused_duration_seconds": 50.0, "away_duration_seconds": 50.0, "unknown_duration_seconds": 0.0,
                    })
                    assert r.status_code == 200 and r.json()["focus_score"] == 50.0

                    ev = {"event_type": "DISTRACTION_DETECTED", "event_class": "distraction_attempt",
                          "incident_id": "inc-1", "dedup_key": "inc-1:distraction"}
                    # deliver SAME incident THREE times (retry/redirect/duplicate) + enforcement
                    for _ in range(3):
                        r = await client.post(f"/session/{session_id}/browser-event", json=ev)
                        assert r.status_code == 200, r.text
                    r = await client.post(f"/session/{session_id}/browser-event", json={
                        "event_type": "ENFORCEMENT_SUCCESS", "event_class": "successful_intervention",
                        "incident_id": "inc-1", "dedup_key": "inc-1:success"})
                    assert r.status_code == 200

                    r = await client.get(f"/session/{session_id}/focus-metrics")
                    data = r.json()
                    # ONE unique distraction attempt (deduped); one successful intervention
                    assert data["unique_distraction_attempts"] == 1, data
                    assert data["successful_interventions"] == 1
                    # browser penalty = 1.0 * 1 = 1; camera 50 -> final 49 (not 3x/4x penalized)
                    assert data["browser_penalty"] == 1.0
                    assert data["focus_score"] == 49.0, data
                    assert data["focus_score"] <= 95.0
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB]); await engine.dispose()
    run(_go())


@requires_pg
def test_browser_event_rejected_on_completed_session():
    session_id = "session_" + uuid.uuid4().hex

    async def _go():
        engine, factory = await _db_factory()
        try:
            await _assert_expected_test_database(factory)
            await _cleanup(factory, [session_id], [USER_A_SUB])
            async with factory() as db:
                row = _make_session(session_id, USER_A_SUB); row.status = "completed"
                db.add(row); await db.commit()
            async with _auth(USER_A_SUB):
                async with _http_client() as client:
                    r = await client.post(f"/session/{session_id}/browser-event", json={
                        "event_type": "DISTRACTION_DETECTED", "event_class": "distraction_attempt", "dedup_key": "x"})
                    assert r.status_code == 409, r.text
                    # completed session cannot receive new checkpoint
                    r = await client.put(f"/session/{session_id}/focus-metrics", json={
                        "focused_duration_seconds": 1.0, "away_duration_seconds": 0.0, "unknown_duration_seconds": 0.0})
                    assert r.status_code == 409
        finally:
            await _cleanup(factory, [session_id], [USER_A_SUB]); await engine.dispose()
    run(_go())
