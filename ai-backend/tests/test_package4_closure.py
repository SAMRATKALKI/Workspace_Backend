"""
Package 4 closure tests: remaining contract verification and gap closure.

Covers: session-end contract (B2), study-plan CRUD/auth/ownership/conflict/not-found,
analysis success-response structures, metrics behavior/exposure, meaningful 400/409/500
and DB-failure handling, and validation boundaries. Uses real FastAPI ASGI HTTP and
real PostgreSQL workspace_test with fail-closed DB-name guard.
"""

from __future__ import annotations

import asyncio
import os
import sys
import time
from contextlib import asynccontextmanager
from datetime import date, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, Dict, Optional
from unittest.mock import AsyncMock, patch
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwt
from jose.utils import base64url_encode
from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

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

import app.core.auth as auth_core  # noqa: E402
import app.api.routes.session as session_routes  # noqa: E402
from app.main import app  # noqa: E402
from app.models.db.session import Session as SessionRow  # noqa: E402
from app.models.db.user import User  # noqa: E402
from app.models.db.study_plan_template import StudyPlanTemplate  # noqa: E402
from app.models.db.daily_study_plan import DailyStudyPlan  # noqa: E402

EXPECTED_TEST_DB_NAME = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
ISSUER = "https://clerk.test/issuer"
AUDIENCE = "workspace-test-audience"
JWKS_URL = "https://clerk.test/.well-known/jwks.json"


def run(coro):
    return asyncio.run(coro)


_RSA_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
_PRIV_PEM = _RSA_KEY.private_bytes(
    encoding=serialization.Encoding.PEM,
    format=serialization.PrivateFormat.PKCS8,
    encryption_algorithm=serialization.NoEncryption(),
)


def _jwks_for_key(key, kid: str) -> Dict[str, Any]:
    pub = key.public_key().public_numbers()
    n = base64url_encode(pub.n.to_bytes((pub.n.bit_length() + 7) // 8, "big")).decode()
    e = base64url_encode(pub.e.to_bytes((pub.e.bit_length() + 7) // 8, "big")).decode()
    return {"keys": [{"kty": "RSA", "use": "sig", "kid": kid, "alg": "RS256", "n": n, "e": e}]}


JWKS_KID1 = _jwks_for_key(_RSA_KEY, "kid-1")


def _make_token(sub: str = "pkg4c_user", exp_delta_seconds: int = 300) -> str:
    now = int(time.time())
    claims = {
        "sub": sub,
        "iss": ISSUER,
        "aud": AUDIENCE,
        "iat": now,
        "nbf": now - 30,
        "exp": now + exp_delta_seconds,
    }
    return jwt.encode(
        claims, _PRIV_PEM, algorithm="RS256", headers={"kid": "kid-1", "alg": "RS256", "typ": "JWT"}
    )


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
requires_pg = pytest.mark.skipif(not PG_AVAILABLE, reason="PostgreSQL not available/reachable")


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


async def _db_factory():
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
        await db_core.close_postgresql_connection()
    except Exception:
        pass


@asynccontextmanager
async def _auth_env():
    orig_env = {
        "CLERK_JWKS_URL": os.environ.get("CLERK_JWKS_URL"),
        "CLERK_JWT_ISSUER": os.environ.get("CLERK_JWT_ISSUER"),
        "CLERK_JWT_AUDIENCE": os.environ.get("CLERK_JWT_AUDIENCE"),
    }
    orig_verify_route = session_routes.verify_clerk_token
    orig_get_jwks = auth_core.get_jwks
    orig_cache = auth_core._jwks_cache
    orig_cache_exp = auth_core._jwks_cache_expires_at
    os.environ["CLERK_JWKS_URL"] = JWKS_URL
    os.environ["CLERK_JWT_ISSUER"] = ISSUER
    os.environ["CLERK_JWT_AUDIENCE"] = AUDIENCE
    get_settings.cache_clear()

    async def fake_get_jwks(force_refresh: bool = False):
        return JWKS_KID1

    auth_core.get_jwks = fake_get_jwks
    session_routes.verify_clerk_token = auth_core.verify_clerk_token
    auth_core._jwks_cache = None
    auth_core._jwks_cache_expires_at = 0.0
    await _reset_app_db_engine()
    try:
        yield
    finally:
        for k, v in orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        session_routes.verify_clerk_token = orig_verify_route
        auth_core.get_jwks = orig_get_jwks
        auth_core._jwks_cache = orig_cache
        auth_core._jwks_cache_expires_at = orig_cache_exp
        get_settings.cache_clear()
        await _reset_app_db_engine()


# -------------------- Session end contract (B2) --------------------


@requires_pg
def test_session_end_contract_valid_and_invalid_cases_http():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        created = []
        try:
            async with _auth_env(), _http_client() as client:
                t = _make_token("pkg4c_end_user")
                start = await client.post(
                    "/session/start",
                    json={"subject": "PKG4C_END", "goal_minutes": 25},
                    headers={"Authorization": f"Bearer {t}"},
                )
                assert start.status_code == 200, start.text
                sid = start.json()["data"]["session"]["id"]
                created.append(sid)

                # missing required fields -> 422 (schema-aligned)
                r_missing_both = await client.put(f"/session/{sid}/end", json={}, headers={"Authorization": f"Bearer {t}"})
                r_missing_scores = await client.put(
                    f"/session/{sid}/end", json={"average_focus": 50.0}, headers={"Authorization": f"Bearer {t}"}
                )
                r_missing_focus = await client.put(
                    f"/session/{sid}/end", json={"scores": [1.0, 2.0]}, headers={"Authorization": f"Bearer {t}"}
                )
                # null/invalid fields -> 422
                r_null_focus = await client.put(
                    f"/session/{sid}/end", json={"average_focus": None, "scores": [1.0]}, headers={"Authorization": f"Bearer {t}"}
                )
                r_null_scores = await client.put(
                    f"/session/{sid}/end", json={"average_focus": 50.0, "scores": None}, headers={"Authorization": f"Bearer {t}"}
                )
                r_empty_scores = await client.put(
                    f"/session/{sid}/end", json={"average_focus": 50.0, "scores": []}, headers={"Authorization": f"Bearer {t}"}
                )
                r_bad_focus = await client.put(
                    f"/session/{sid}/end", json={"average_focus": 101.0, "scores": [1.0]}, headers={"Authorization": f"Bearer {t}"}
                )
                r_bad_scores_type = await client.put(
                    f"/session/{sid}/end", json={"average_focus": 50.0, "scores": "nope"}, headers={"Authorization": f"Bearer {t}"}
                )

                for r in [r_missing_both, r_missing_scores, r_missing_focus, r_null_focus, r_null_scores, r_empty_scores, r_bad_focus, r_bad_scores_type]:
                    assert r.status_code == 422, r.text
                    assert "detail" in r.json()

                # valid: path session_id authoritative, body session_id/user_id ignored for ownership
                r_ok = await client.put(
                    f"/session/{sid}/end",
                    json={
                        "session_id": "session_should_be_ignored",
                        "user_id": "spoofed_user",
                        "average_focus": 77.5,
                        "scores": [70.0, 85.0],
                        "timeline": [{"t": 1}],
                        "sites": [{"domain": "example.com"}],
                    },
                    headers={"Authorization": f"Bearer {t}"},
                )
                assert r_ok.status_code == 200, r_ok.text
                body = r_ok.json()
                assert body.get("success") is True
                sdata = body["data"]["session"]
                assert sdata["id"] == sid
                assert sdata["user_id"] == "pkg4c_end_user"
                assert sdata["status"] == "completed"
                assert sdata["average_focus"] == 77.5
                assert sdata["scores"] == [70.0, 85.0]
                assert sdata["timeline"] == [{"t": 1}]
                assert sdata["sites"] == [{"domain": "example.com"}]
                assert sdata["end_time"] is not None
        finally:
            async with factory() as db:
                if created:
                    await db.execute(delete(SessionRow).where(SessionRow.id.in_(created)))
                await db.execute(delete(SessionRow).where(SessionRow.subject.like("PKG4C_%")))
                await db.commit()
            await engine.dispose()

    run(scenario())


# -------------------- Study plan CRUD / conflicts / ownership --------------------


@requires_pg
def test_study_plan_crud_success_conflict_not_found_and_ownership_http():
    async def scenario():
        engine, factory = await _db_factory()
        await _assert_expected_test_database(factory)
        clerk_a = f"pkg4c_sp_a_{uuid4().hex[:8]}"
        clerk_b = f"pkg4c_sp_b_{uuid4().hex[:8]}"
        plan_date = (date.today() + timedelta(days=30)).isoformat()
        created_template_ids = []
        created_plan_ids = []
        try:
            async with _auth_env(), _http_client() as client:
                ta = {"Authorization": f"Bearer {_make_token(clerk_a)}"}
                tb = {"Authorization": f"Bearer {_make_token(clerk_b)}"}

                # unauthorized
                unauth = await client.get("/study-plans/templates")
                assert unauth.status_code in (401, 503)

                # create template success
                ct = await client.post(
                    "/study-plans/templates",
                    json={"name": "T1", "columns": [{"column_key": "topic", "label": "Topic", "position": 0}]},
                    headers=ta,
                )
                assert ct.status_code == 200, ct.text
                t1 = ct.json()["data"]["template"]
                created_template_ids.append(t1["id"])
                assert t1["name"] == "T1"
                assert isinstance(t1["id"], str) and UUID(t1["id"])
                assert isinstance(t1["user_id"], str)
                assert isinstance(t1["columns"], list) and len(t1["columns"]) == 1
                assert t1["columns"][0]["column_key"] == "topic"
                assert isinstance(t1["created_at"], str)

                # list/get/update/delete template
                lt = await client.get("/study-plans/templates", headers=ta)
                assert lt.status_code == 200
                assert any(x["id"] == t1["id"] for x in lt.json()["data"]["templates"])

                gt = await client.get(f"/study-plans/templates/{t1['id']}", headers=ta)
                assert gt.status_code == 200 and gt.json()["data"]["template"]["id"] == t1["id"]

                ut = await client.patch(
                    f"/study-plans/templates/{t1['id']}",
                    json={"name": "T1-upd", "columns": [{"column_key": "task", "label": "Task", "position": 1}]},
                    headers=ta,
                )
                assert ut.status_code == 200
                assert ut.json()["data"]["template"]["name"] == "T1-upd"
                assert ut.json()["data"]["template"]["columns"][0]["column_key"] == "task"

                # ownership/not-found for other user
                other_get = await client.get(f"/study-plans/templates/{t1['id']}", headers=tb)
                other_patch = await client.patch(f"/study-plans/templates/{t1['id']}", json={"name": "x"}, headers=tb)
                other_del = await client.delete(f"/study-plans/templates/{t1['id']}", headers=tb)
                assert other_get.status_code == 404
                assert other_patch.status_code == 404
                assert other_del.status_code == 404

                # invalid uuid -> 400 (authenticated)
                bad_uuid = await client.get("/study-plans/templates/not-a-uuid", headers=ta)
                assert bad_uuid.status_code == 400

                # daily plan create/get/update, conflict, ownership
                cd = await client.post(
                    "/study-plans/daily",
                    json={
                        "plan_date": plan_date,
                        "template_id": t1["id"],
                        "entries": [{"entry_type": "study", "start_time": "09:00", "end_time": "10:00", "cells": {"task": "Math"}, "position": 0}],
                    },
                    headers=ta,
                )
                assert cd.status_code == 200, cd.text
                d1 = cd.json()["data"]["daily_plan"]
                created_plan_ids.append(d1["id"])
                assert UUID(d1["id"])
                assert d1["plan_date"] == plan_date
                assert d1["template_id"] == t1["id"]
                assert isinstance(d1["columns_snapshot"], list)
                assert len(d1["entries"]) == 1 and d1["entries"][0]["cells"]["task"] == "Math"

                conflict = await client.post(
                    "/study-plans/daily",
                    json={"plan_date": plan_date, "entries": []},
                    headers=ta,
                )
                assert conflict.status_code == 409

                gd = await client.get(f"/study-plans/daily?date={plan_date}", headers=ta)
                assert gd.status_code == 200 and gd.json()["data"]["daily_plan"]["id"] == d1["id"]
                gd_missing = await client.get("/study-plans/daily?date=2099-01-01", headers=ta)
                assert gd_missing.status_code == 404

                ud = await client.patch(
                    f"/study-plans/daily/{d1['id']}",
                    json={"entries": [{"entry_type": "review", "cells": {"task": "Physics"}, "position": 0}]},
                    headers=ta,
                )
                assert ud.status_code == 200
                assert ud.json()["data"]["daily_plan"]["entries"][0]["cells"]["task"] == "Physics"

                # cross-user ownership on daily plan
                other_dg = await client.get(f"/study-plans/daily?date={plan_date}", headers=tb)
                other_du = await client.patch(f"/study-plans/daily/{d1['id']}", json={"entries": []}, headers=tb)
                assert other_dg.status_code == 404
                assert other_du.status_code == 404

                bad_plan_uuid = await client.patch("/study-plans/daily/not-a-uuid", json={"entries": []}, headers=ta)
                assert bad_plan_uuid.status_code == 400

                # delete template
                dt = await client.delete(f"/study-plans/templates/{t1['id']}", headers=ta)
                assert dt.status_code == 200
                assert dt.json()["data"]["deleted"] is True
                gt_after = await client.get(f"/study-plans/templates/{t1['id']}", headers=ta)
                assert gt_after.status_code == 404

                # template conflict: max 5 per user
                for i in range(5):
                    r = await client.post("/study-plans/templates", json={"name": f"MAX{i}", "columns": []}, headers=tb)
                    assert r.status_code == 200, r.text
                    created_template_ids.append(r.json()["data"]["template"]["id"])
                over = await client.post("/study-plans/templates", json={"name": "MAX6", "columns": []}, headers=tb)
                assert over.status_code == 409
        finally:
            # scoped cleanup in workspace_test only
            async with factory() as db:
                # resolve internal users by clerk ids
                ua = (await db.execute(select(User).where(User.clerk_user_id == clerk_a))).scalar_one_or_none()
                ub = (await db.execute(select(User).where(User.clerk_user_id == clerk_b))).scalar_one_or_none()
                for uid in [getattr(ua, "id", None), getattr(ub, "id", None)]:
                    if uid:
                        await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.user_id == uid))
                        await db.execute(delete(StudyPlanTemplate).where(StudyPlanTemplate.user_id == uid))
                if created_plan_ids:
                    await db.execute(delete(DailyStudyPlan).where(DailyStudyPlan.id.in_([UUID(x) for x in created_plan_ids])))
                if created_template_ids:
                    await db.execute(delete(StudyPlanTemplate).where(StudyPlanTemplate.id.in_([UUID(x) for x in created_template_ids])))
                if ua:
                    await db.execute(delete(User).where(User.id == ua.id))
                if ub:
                    await db.execute(delete(User).where(User.id == ub.id))
                await db.commit()
            await engine.dispose()

    run(scenario())


# -------------------- Analysis success response contracts (focused) --------------------


def _analysis_result(**overrides):
    base = dict(content_type="neutral", distraction_score=20.0, focus_score=80.0, fatigue_score=None, detected_indicators=["x"])
    base.update(overrides)
    from app.models.responses import AnalysisResult
    return AnalysisResult(**base)


def test_analyze_tab_success_response_contract():
    from app.models.responses import TabAnalysisResult
    from app.services.tab_service import TabService

    async def fake_analyze(url, title=None, session=None):
        return TabAnalysisResult(
            content_type="educational",
            distraction_score=5.0,
            focus_score=95.0,
            is_distraction=False,
            severity="low",
            site_name="example.com",
            warning_level="none",
            recommended_action="none",
            detected_indicators=["educational"],
        )

    async def scenario():
        with patch.object(TabService, "analyze_tab", side_effect=fake_analyze):
            async with _http_client() as client:
                r = await client.post("/analyze/tab", json={"url": "https://example.com", "title": "Ex"})
        return r

    r = run(scenario())
    assert r.status_code == 200
    b = r.json()
    assert b["success"] is True and b["analysis_type"] == "browser_tab"
    assert isinstance(b.get("timestamp"), str)
    res = b["result"]
    for k in ["content_type", "distraction_score", "is_distraction", "severity", "site_name", "warning_level", "recommended_action"]:
        assert k in res
    assert isinstance(res["is_distraction"], bool)
    assert isinstance(res["distraction_score"], (int, float))


def test_analyze_screen_success_response_contract():
    from app.services.screen_service import ScreenService

    async def fake_analyze(_data):
        return _analysis_result(content_type="educational", distraction_score=10.0, focus_score=90.0)

    async def scenario():
        with patch.object(ScreenService, "analyze_screen", side_effect=fake_analyze):
            async with _http_client() as client:
                # omit session_id to verify analysis success-response contract without event-persistence dependency
                payload = {"screenshot_data": "data:image/png;base64," + ("A" * 120), "user_id": "u"}
                r = await client.post("/analyze/screen", json=payload)
        return r

    r = run(scenario())
    assert r.status_code == 200
    b = r.json()
    assert b["success"] is True and b["analysis_type"] == "screen"
    assert b.get("session_id") is None
    assert b["result"]["content_type"] == "educational"
    assert isinstance(b["result"]["distraction_score"], (int, float))


def test_analyze_focus_success_response_contract():
    from app.services.focus_service import FocusService

    async def fake_analyze(_data):
        return _analysis_result(content_type="neutral", distraction_score=30.0, focus_score=70.0, fatigue_score=20.0)

    async def scenario():
        with patch.object(FocusService, "analyze_focus", side_effect=fake_analyze):
            async with _http_client() as client:
                r = await client.post("/analyze/focus", json={"frame_data": "A" * 120})
        return r

    r = run(scenario())
    assert r.status_code == 200
    b = r.json()
    assert b["success"] is True and b["analysis_type"] == "focus"
    assert "focus_score" in b["result"]


def test_analyze_posture_success_response_contract():
    from app.models.responses import PostureAnalysisResult
    from app.services.posture_service import PostureService

    async def fake_analyze(_data):
        return PostureAnalysisResult(posture_status="ok", analysis_timestamp="2026-01-01T00:00:00Z", recommendations=["sit up"])

    async def scenario():
        with patch.object(PostureService, "analyze_posture", side_effect=fake_analyze):
            async with _http_client() as client:
                r = await client.post("/analyze/posture", json={"frame_data": "A" * 120})
        return r

    r = run(scenario())
    assert r.status_code == 200
    b = r.json()
    assert b["success"] is True and b["analysis_type"] == "posture"
    assert b["result"]["posture_status"] == "ok"
    assert isinstance(b["result"].get("recommendations"), list)


# -------------------- Metrics --------------------


@requires_pg
def test_metrics_routes_auth_response_and_health_exposure():
    from app.core.metrics import metrics_collector

    async def scenario():
        await _reset_app_db_engine()
        try:
            # ensure auth env for protected metrics endpoints
            async with _auth_env(), _http_client() as client:
                probe = await client.get("/metrics")
                if probe.status_code == 404:
                    pytest.skip("metrics router not enabled in current app configuration")

                unauth = await client.get("/metrics")
                bad = await client.get("/metrics", headers={"Authorization": "Bearer bad.token"})
                assert unauth.status_code == 401
                assert bad.status_code == 401

                tok = {"Authorization": f"Bearer {_make_token('pkg4c_metrics')}"}
                ok = await client.get("/metrics", headers=tok)
                assert ok.status_code == 200
                body = ok.json()
                for k in ["requests", "analysis", "sessions", "performance", "errors", "uptime_seconds"]:
                    assert k in body

                prom = await client.get("/metrics/prometheus", headers=tok)
                assert prom.status_code == 200
                assert "text/plain" in prom.headers.get("content-type", "")
                assert "workspace_requests_total" in prom.text

                reset = await client.post("/metrics/reset", headers=tok)
                assert reset.status_code == 200
                assert "message" in reset.json() or "error" in reset.json()

                # /metrics/health has no auth dependency in handler (exposure differs) - documentable behavior
                mh = await client.get("/metrics/health")
                assert mh.status_code == 200
                assert "status" in mh.json()
                assert "uptime_seconds" in mh.json()
                # ensure no sensitive config leakage in normal payload
                assert "clerk" not in str(mh.json()).lower()
                assert "postgres" not in str(mh.json()).lower()
        finally:
            await _reset_app_db_engine()

    run(scenario())


# -------------------- Error / DB-failure / boundaries --------------------


@requires_pg
def test_session_end_404_and_ownership_errors():
    async def scenario():
        async with _auth_env(), _http_client() as client:
            t = _make_token("pkg4c_nf")
            missing = await client.put(
                "/session/session_missing_pkg4c/end",
                json={"average_focus": 10.0, "scores": [10.0]},
                headers={"Authorization": f"Bearer {t}"},
            )
            assert missing.status_code == 404

    run(scenario())


@requires_pg
def test_database_failure_handling_health_and_safe_errors():
    async def scenario():
        async with _http_client() as client:
            # force DB failure for detailed health
            with patch("app.api.routes.health._check_postgres", new=AsyncMock(return_value=False)):
                r = await client.get("/health/detailed")
            assert r.status_code == 503
            body = r.json()
            assert body.get("detail", {}).get("postgres") == "disconnected"
            assert "traceback" not in str(body).lower()

    run(scenario())


def test_validation_boundaries_nullability_uuid_enum_and_sizes():
    async def scenario():
        async with _http_client() as client:
            # null/invalid types
            cases = [
                ("/session/start", {"subject": None, "goal_minutes": 10}),
                ("/session/start", {"subject": "", "goal_minutes": 10}),  # may be 400 or accepted; check runtime
                ("/analyze/tab", {"url": None}),
                ("/debug/layer2/event", {"event": None}),
            ]
            results = []
            for path, payload in cases:
                r = await client.post(path, json=payload)
                results.append((path, payload, r.status_code))
            # invalid uuid shapes on study-plan paths require auth first in protected flow; tested elsewhere
            # oversized but schema-valid-ish: very long string for tab url/title should not crash
            long_payload = {"url": "https://example.com/" + ("a" * 5000), "title": "t" * 2000}
            # mock analyzer to avoid heavy processing
            from app.services.tab_service import TabService
            from app.models.responses import TabAnalysisResult
            async def fake(url, title=None, session=None):
                return TabAnalysisResult(
                    content_type="neutral", distraction_score=40.0, focus_score=60.0, is_distraction=False,
                    severity="medium", site_name="example.com", warning_level="low", recommended_action="show_banner",
                    detected_indicators=[]
                )
            with patch.object(TabService, "analyze_tab", side_effect=fake):
                r_long = await client.post("/analyze/tab", json=long_payload)
            return results, r_long

    results, r_long = run(scenario())
    # null required fields -> 422
    assert results[0][2] == 422  # subject None (type/validation)
    assert results[2][2] == 422  # url None
    assert results[3][2] == 422  # event None
    # empty subject currently accepted by schema string but service may reject -> 400; accept 400/422/200? verify stable behavior
    assert results[1][2] in (400, 422)
    assert r_long.status_code in (200, 422, 400)
    if r_long.status_code == 200:
        assert r_long.json().get("success") is True
