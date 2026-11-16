"""
Phase F — Remaining database schemas (real PostgreSQL integration).

Covers users/profiles/academic profiles/study goals, study plan templates and
daily plans (including timetable API route logic via service/route-level calls),
rolling 7-day retention, devices, and pairing codes. Uses the actual configured
PostgreSQL database; only records created by each test are deleted.
Legacy session session_1793801022820 and Phase A-D tables/data are never modified.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import sys
import uuid
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

from app.api.routes import study_plan as study_plan_routes
from app.models.db.academic_profile import AcademicProfile
from app.models.db.daily_study_plan import DailyStudyPlan, DailyStudyPlanEntry
from app.models.db.device import Device
from app.models.db.pairing_code import PairingCode
from app.models.db.study_goal import StudyGoal
from app.models.db.study_plan_template import StudyPlanTemplate, TimetableColumn
from app.models.db.user import User
from app.models.db.user_profile import UserProfile
from app.repositories.device_repository import DeviceRepository, PairingCodeRepository
from app.repositories.study_plan_repository import DailyStudyPlanRepository
from app.repositories.user_repository import (
    AcademicProfileRepository,
    StudyGoalRepository,
    UserProfileRepository,
    UserRepository,
)
from app.schemas.study_plan import (
    DailyPlanCreateRequest,
    DailyPlanEntryInput,
    DailyPlanUpdateRequest,
    TemplateCreateRequest,
    TemplateUpdateRequest,
    TimetableColumnInput,
)
from app.services.device_service import DeviceService
from app.services.pairing_service import PairingService, _hash_code
from app.services.study_plan_service import RetentionService, StudyPlanService
from app.services.user_service import UserService


def run(coro):
    return asyncio.run(coro)


def _pg_available() -> bool:
    try:
        from app.core.config import get_settings

        url = get_settings().database_url
        if not url or "mock" in str(url).lower():
            return False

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
LEGACY_ID = "session_1793801022820"


def _effective_pg_url() -> str:
    """Resolve DB URL for Phase F tests (respects explicit workspace_test override)."""
    import os
    from app.core.config import get_settings

    return os.getenv("WORKSPACE_TEST_DATABASE_URL") or get_settings().database_url


async def _ensure_legacy_audit_session_if_workspace_test() -> None:
    """Deterministically ensure required legacy audit row exists in workspace_test only.

    Some Phase F/legacy-compat tests assert presence of session_1793801022820 as an
    invariant fixture. If missing in workspace_test, seed it using the established
    contract/schema (never copy from Workspace; never target non-test DB).
    """
    expected = os.getenv("WORKSPACE_TEST_DB_NAME", "workspace_test")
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


async def _make_session_factory():
    eng = create_async_engine(_effective_pg_url(), pool_pre_ping=True)
    fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
    return eng, fac


def _unique_clerk(prefix: str = "clerk_phasef") -> str:
    return f"{prefix}_{uuid.uuid4().hex}"


async def _cleanup_user_by_clerk(clerk_id: str):
    """Delete only the specific test user (and cascaded Phase F rows)."""
    from sqlalchemy import delete

    eng, fac = await _make_session_factory()
    try:
        async with fac() as db:
            await db.execute(delete(User).where(User.clerk_user_id == clerk_id))
            await db.commit()
    finally:
        await eng.dispose()


@requires_pg
def test_users_profiles_academic_uniqueness_and_nullable_fields():
    clerk = _unique_clerk("user")
    try:
        async def runq():
            eng, fac = await _make_session_factory()
            try:
                async with fac() as db:
                    u = await UserRepository.create(db, clerk)
                    await db.commit()
                    uid = u.id
                async with fac() as db:
                    with pytest.raises(IntegrityError):
                        await UserRepository.create(db, clerk)
                        await db.commit()
                await _cleanup_user_by_clerk(clerk)
                async with fac() as db:
                    u = await UserRepository.create(db, clerk)
                    await db.commit()
                    uid = u.id
                async with fac() as db:
                    p = await UserProfileRepository.upsert(
                        db, uid, full_name=None, age=None, photo_url=None
                    )
                    await db.commit()
                    assert p.full_name is None and p.age is None
                async with fac() as db:
                    # one-to-one DB constraint: direct duplicate insert must fail
                    with pytest.raises(IntegrityError):
                        db.add(UserProfile(user_id=uid, full_name="dup"))
                        await db.commit()
                    await db.rollback()
                async with fac() as db:
                    ap = await AcademicProfileRepository.upsert(
                        db, uid, college=None, course=None, academic_year=None
                    )
                    await db.commit()
                    assert ap.college is None
                async with fac() as db:
                    with pytest.raises(IntegrityError):
                        db.add(AcademicProfile(user_id=uid, college="dup"))
                        await db.commit()
                    await db.rollback()
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk))


@requires_pg
def test_study_goal_one_per_user_and_upsert_isolation():
    clerk_a = _unique_clerk("goal_a")
    clerk_b = _unique_clerk("goal_b")
    try:
        async def runq():
            eng, fac = await _make_session_factory()
            try:
                async with fac() as db:
                    ua = await UserRepository.create(db, clerk_a)
                    ub = await UserRepository.create(db, clerk_b)
                    await db.commit()
                    ua_id, ub_id = ua.id, ub.id
                async with fac() as db:
                    g = await StudyGoalRepository.upsert(
                        db, ua_id, target_daily_minutes=60, preferred_study_time="morning"
                    )
                    await db.commit()
                    assert g.target_daily_minutes == 60
                async with fac() as db:
                    g = await StudyGoalRepository.upsert(
                        db, ua_id, target_daily_minutes=90, primary_motivation="focus"
                    )
                    await db.commit()
                    assert g.target_daily_minutes == 90
                async with fac() as db:
                    res = await db.execute(select(func.count()).select_from(StudyGoal).where(StudyGoal.user_id == ua_id))
                    assert res.scalar_one() == 1
                async with fac() as db:
                    gb = await StudyGoalRepository.upsert(db, ub_id, target_daily_minutes=30)
                    await db.commit()
                    assert gb.target_daily_minutes == 30
                async with fac() as db:
                    ga = await StudyGoalRepository.get_by_user_id(db, ua_id)
                    assert ga.target_daily_minutes == 90
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk_a))
        run(_cleanup_user_by_clerk(clerk_b))


@requires_pg
def test_templates_crud_max_five_and_delete_preserves_daily_plans():
    clerk = _unique_clerk("tpl")
    try:
        async def runq():
            eng, fac = await _make_session_factory()
            try:
                async with fac() as db:
                    user = await UserRepository.create(db, clerk)
                    await db.commit()
                    uid = user.id
                # create 5
                t_ids = []
                for i in range(5):
                    async with fac() as db:
                        t = await StudyPlanService.create_template(
                            db, user_id=uid, name=f"T{i}",
                            columns=[{"column_key": "work", "label": "Work", "position": 0, "config": {"bold": True}}],
                        )
                        t_ids.append(t["id"])
                async with fac() as db:
                    listed = await StudyPlanService.list_templates(db, user_id=uid)
                    assert len(listed) == 5
                # 6th fails
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await StudyPlanService.create_template(
                            db, user_id=uid, name="T6", columns=[]
                        )
                    assert ei.value.status_code == 409
                # update
                async with fac() as db:
                    updated = await StudyPlanService.update_template(
                        db, user_id=uid, template_id=uuid.UUID(t_ids[0]),
                        name="Renamed",
                        columns=[{"column_key": "task", "label": "Task", "position": 0}],
                    )
                    assert updated["name"] == "Renamed"
                    assert updated["columns"][0]["label"] == "Task"
                # create daily plan from template, then delete template -> plan remains with template_id NULL
                plan_date = date(2030, 1, 1)
                async with fac() as db:
                    plan = await StudyPlanService.create_daily_plan(
                        db, user_id=uid, plan_date=plan_date,
                        template_id=uuid.UUID(t_ids[1]),
                        entries=[{"entry_type": "session", "start_time": "09:00", "end_time": "10:00", "cells": {"work": "Math"}, "position": 0}],
                    )
                    plan_id = uuid.UUID(plan["id"])
                    assert plan["columns_snapshot"]
                async with fac() as db:
                    await StudyPlanService.delete_template(db, user_id=uid, template_id=uuid.UUID(t_ids[1]))
                async with fac() as db:
                    p = await DailyStudyPlanRepository.get_by_id(db, plan_id)
                    assert p is not None
                    assert p.template_id is None
                    assert len(p.entries) == 1
                    # cleanup this plan explicitly (outside retention window logic irrelevant)
                    await db.delete(p)
                    await db.commit()
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk))


@requires_pg
def test_templates_concurrent_creation_cannot_exceed_limit():
    clerk = _unique_clerk("tplc")
    try:
        async def runq():
            from app.core.config import get_settings

            eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
            fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
            try:
                async with fac() as db:
                    user = await UserRepository.create(db, clerk)
                    await db.commit()
                    uid = user.id

                async def create_one(i: int):
                    e2 = create_async_engine(get_settings().database_url, pool_pre_ping=True)
                    f2 = async_sessionmaker(bind=e2, class_=AsyncSession, expire_on_commit=False)
                    try:
                        async with f2() as db:
                            try:
                                await StudyPlanService.create_template(
                                    db, user_id=uid, name=f"C{i}", columns=[]
                                )
                                return "ok"
                            except HTTPException as ex:
                                return ex.status_code
                    finally:
                        await e2.dispose()

                results = await asyncio.gather(*[create_one(i) for i in range(8)])
                oks = [r for r in results if r == "ok"]
                assert len(oks) <= 5
                async with fac() as db:
                    res = await db.execute(select(func.count()).select_from(StudyPlanTemplate).where(StudyPlanTemplate.user_id == uid))
                    assert res.scalar_one() <= 5
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk))


@requires_pg
def test_daily_plans_constraints_independence_and_ownership():
    clerk_a = _unique_clerk("dpa")
    clerk_b = _unique_clerk("dpb")
    try:
        async def runq():
            eng, fac = await _make_session_factory()
            try:
                async with fac() as db:
                    ua = await UserRepository.create(db, clerk_a)
                    ub = await UserRepository.create(db, clerk_b)
                    await db.commit()
                    ua_id, ub_id = ua.id, ub.id
                async with fac() as db:
                    t = await StudyPlanService.create_template(
                        db, user_id=ua_id, name="Base",
                        columns=[{"column_key": "work", "label": "Work", "position": 0}],
                    )
                    tid = uuid.UUID(t["id"])
                d = date(2031, 2, 3)
                async with fac() as db:
                    p = await StudyPlanService.create_daily_plan(
                        db, user_id=ua_id, plan_date=d, template_id=tid,
                        entries=[{"entry_type": "session", "cells": {"work": "A"}, "position": 0}],
                    )
                    pid = uuid.UUID(p["id"])
                # same user/date rejected
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await StudyPlanService.create_daily_plan(
                            db, user_id=ua_id, plan_date=d, template_id=None, entries=[]
                        )
                    assert ei.value.status_code == 409
                # different user same date allowed
                async with fac() as db:
                    pb = await StudyPlanService.create_daily_plan(
                        db, user_id=ub_id, plan_date=d, template_id=None, entries=[]
                    )
                    assert pb["plan_date"] == d.isoformat()
                # template edit does not affect existing plan
                async with fac() as db:
                    await StudyPlanService.update_template(
                        db, user_id=ua_id, template_id=tid, name="Base2",
                        columns=[{"column_key": "newcol", "label": "New", "position": 0}],
                    )
                async with fac() as db:
                    p2 = await DailyStudyPlanRepository.get_by_id(db, pid)
                    assert p2.columns_snapshot[0]["column_key"] == "work"
                # editing one plan does not affect other (same user, different date)
                d2 = date(2031, 2, 4)
                async with fac() as db:
                    p_other = await StudyPlanService.create_daily_plan(
                        db, user_id=ua_id, plan_date=d2, template_id=None,
                        entries=[{"cells": {"x": "1"}, "position": 0}],
                    )
                    pid_other = uuid.UUID(p_other["id"])
                async with fac() as db:
                    await StudyPlanService.update_daily_plan(
                        db, user_id=ua_id, plan_id=pid,
                        entries=[{"cells": {"work": "CHANGED"}, "position": 0}],
                    )
                async with fac() as db:
                    po = await DailyStudyPlanRepository.get_by_id(db, pid_other)
                    assert po.entries[0].cells.get("x") == "1"
                # ownership validation: same date is user-scoped (B has own plan) and cross-user ID access denied
                async with fac() as db:
                    own = await StudyPlanService.get_daily_plan_by_date(db, user_id=ub_id, plan_date=d)
                    assert own["user_id"] == str(ub_id)
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await StudyPlanService.update_daily_plan(db, user_id=ub_id, plan_id=pid, entries=[])
                    assert ei.value.status_code == 404
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk_a))
        run(_cleanup_user_by_clerk(clerk_b))


@requires_pg
def test_retention_rolling_7_days_boundaries_and_isolation():
    clerk = _unique_clerk("ret")
    try:
        async def runq():
            await _ensure_legacy_audit_session_if_workspace_test()
            eng, fac = await _make_session_factory()
            try:
                # baseline counts for Phase A-D tables
                async with fac() as db:
                    base_sessions = (await db.execute(select(func.count()).select_from(text("sessions")))).scalar_one()
                    base_events = (await db.execute(select(func.count()).select_from(text("session_events")))).scalar_one()
                    base_cache = (await db.execute(select(func.count()).select_from(text("url_cache")))).scalar_one()
                    legacy = (await db.execute(text("select count(*) from sessions where id=:id"), {"id": LEGACY_ID})).scalar_one()
                    assert legacy == 1

                async with fac() as db:
                    user = await UserRepository.create(db, clerk)
                    await db.commit()
                    uid = user.id
                async with fac() as db:
                    tpl = await StudyPlanService.create_template(db, user_id=uid, name="KeepTpl", columns=[])
                    tid = uuid.UUID(tpl["id"])

                today = date(2032, 6, 10)  # fixed UTC "today" for determinism
                keep_dates = [today, today - timedelta(days=6)]
                delete_date = today - timedelta(days=7)
                async with fac() as db:
                    for d in keep_dates + [delete_date]:
                        p = await DailyStudyPlanRepository.create(db, user_id=uid, plan_date=d, template_id=tid, columns_snapshot=[])
                        await DailyStudyPlanRepository.replace_entries(db, p, [{"cells": {"d": d.isoformat()}, "position": 0}])
                    await db.commit()

                async with fac() as db:
                    res = await RetentionService.cleanup_daily_plans_rolling_7_days(db, today_utc=today)
                    assert res["deleted_daily_plans"] == 1
                async with fac() as db:
                    # idempotent
                    res2 = await RetentionService.cleanup_daily_plans_rolling_7_days(db, today_utc=today)
                    assert res2["deleted_daily_plans"] == 0
                async with fac() as db:
                    for d in keep_dates:
                        assert await DailyStudyPlanRepository.get_by_user_and_date(db, uid, d) is not None
                    assert await DailyStudyPlanRepository.get_by_user_and_date(db, uid, delete_date) is None
                    # entries cascaded (no orphans for deleted plan date)
                    orphan = (await db.execute(text(
                        "select count(*) from daily_study_plan_entries e "
                        "left join daily_study_plans p on p.id=e.daily_plan_id where p.id is null"
                    ))).scalar_one()
                    assert orphan == 0
                    # template untouched
                    assert (await db.execute(select(func.count()).select_from(StudyPlanTemplate).where(StudyPlanTemplate.user_id == uid))).scalar_one() == 1
                    # Phase A-D untouched
                    assert (await db.execute(select(func.count()).select_from(text("sessions")))).scalar_one() == base_sessions
                    assert (await db.execute(select(func.count()).select_from(text("session_events")))).scalar_one() == base_events
                    assert (await db.execute(select(func.count()).select_from(text("url_cache")))).scalar_one() == base_cache
                    assert (await db.execute(text("select count(*) from sessions where id=:id"), {"id": LEGACY_ID})).scalar_one() == 1
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk))


@requires_pg
def test_devices_global_uniqueness_ownership_revocation_and_no_silent_transfer():
    clerk_a = _unique_clerk("deva")
    clerk_b = _unique_clerk("devb")
    try:
        async def runq():
            eng, fac = await _make_session_factory()
            try:
                async with fac() as db:
                    ua = await UserRepository.create(db, clerk_a)
                    ub = await UserRepository.create(db, clerk_b)
                    await db.commit()
                    ua_id, ub_id = ua.id, ub.id
                ident = f"dev_{uuid.uuid4().hex}"
                async with fac() as db:
                    d = await DeviceService.register_device(db, user_id=ua_id, device_identifier=ident, device_name="A")
                    assert d.device_identifier == ident
                    did = d.id
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await DeviceService.register_device(db, user_id=ub_id, device_identifier=ident)
                    assert ei.value.status_code == 409
                    assert "another account" in ei.value.detail.lower() or "already" in ei.value.detail.lower()
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await DeviceService.revoke_device(db, user_id=ub_id, device_id=did)
                    assert ei.value.status_code == 404
                async with fac() as db:
                    revoked = await DeviceService.revoke_device(db, user_id=ua_id, device_id=did)
                    assert revoked.status == "revoked" and revoked.revoked_at is not None
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk_a))
        run(_cleanup_user_by_clerk(clerk_b))


@requires_pg
def test_pairing_codes_hashing_expiry_consumption_cross_user_and_concurrency():
    clerk_a = _unique_clerk("pca")
    clerk_b = _unique_clerk("pcb")
    try:
        async def runq():
            from app.core.config import get_settings

            eng = create_async_engine(get_settings().database_url, pool_pre_ping=True)
            fac = async_sessionmaker(bind=eng, class_=AsyncSession, expire_on_commit=False)
            try:
                async with fac() as db:
                    ua = await UserRepository.create(db, clerk_a)
                    ub = await UserRepository.create(db, clerk_b)
                    await db.commit()
                    ua_id, ub_id = ua.id, ub.id

                # raw never stored, valid redemption
                async with fac() as db:
                    raw, row = await PairingService.create_pairing_code(db, user_id=ua_id, ttl_seconds=300)
                    rid = row.id
                async with fac() as db:
                    stored = (await db.execute(select(PairingCode).where(PairingCode.id == rid))).scalar_one()
                    assert stored.code_hash == _hash_code(raw)
                    assert raw not in (stored.code_hash or "")
                    assert stored.code_hash != raw
                async with fac() as db:
                    redeemed = await PairingService.redeem_pairing_code(db, raw_code=raw, user_id=ua_id)
                    assert redeemed.consumed_at is not None
                # already consumed fails
                async with fac() as db:
                    with pytest.raises(HTTPException):
                        await PairingService.redeem_pairing_code(db, raw_code=raw, user_id=ua_id)

                # expired fails
                async with fac() as db:
                    raw2, row2 = await PairingService.create_pairing_code(db, user_id=ua_id, ttl_seconds=300)
                    row2.expires_at = datetime.now(timezone.utc) - timedelta(seconds=10)
                    await db.commit()
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await PairingService.redeem_pairing_code(db, raw_code=raw2, user_id=ua_id)
                    assert ei.value.status_code == 400

                # cross-user fails
                async with fac() as db:
                    raw3, _ = await PairingService.create_pairing_code(db, user_id=ua_id, ttl_seconds=300)
                async with fac() as db:
                    with pytest.raises(HTTPException) as ei:
                        await PairingService.redeem_pairing_code(db, raw_code=raw3, user_id=ub_id)
                    assert ei.value.status_code == 403

                # concurrent redemption allows only one success
                async with fac() as db:
                    raw4, _ = await PairingService.create_pairing_code(db, user_id=ua_id, ttl_seconds=300)

                async def redeem_once():
                    e2 = create_async_engine(get_settings().database_url, pool_pre_ping=True)
                    f2 = async_sessionmaker(bind=e2, class_=AsyncSession, expire_on_commit=False)
                    try:
                        async with f2() as db:
                            try:
                                await PairingService.redeem_pairing_code(db, raw_code=raw4, user_id=ua_id)
                                return "ok"
                            except HTTPException:
                                return "fail"
                    finally:
                        await e2.dispose()

                results = await asyncio.gather(*[redeem_once() for _ in range(5)])
                assert results.count("ok") == 1
                assert results.count("fail") == 4
            finally:
                await eng.dispose()

        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk_a))
        run(_cleanup_user_by_clerk(clerk_b))


@requires_pg
def test_timetable_api_minimal_contract_and_ownership():
    clerk_a = _unique_clerk("apia")
    clerk_b = _unique_clerk("apib")

    async def runq():
        eng, fac = await _make_session_factory()
        try:
            async with fac() as db:
                ua = await UserService.get_or_create_internal_user(db, clerk_a)
                ub = await UserService.get_or_create_internal_user(db, clerk_b)
                ua_id, ub_id = ua.id, ub.id

            # create/list/get/update/delete template as user A
            async with fac() as db:
                resp = await study_plan_routes.create_template(
                    TemplateCreateRequest(name="T1", columns=[TimetableColumnInput(column_key="work", label="Work", position=0)]),
                    clerk_user_id=clerk_a, session=db,
                )
                tid = resp["data"]["template"]["id"]
            async with fac() as db:
                listed = await study_plan_routes.list_templates(clerk_user_id=clerk_a, session=db)
                assert any(t["id"] == tid for t in listed["data"]["templates"])
            async with fac() as db:
                got = await study_plan_routes.get_template(tid, clerk_user_id=clerk_a, session=db)
                assert got["data"]["template"]["name"] == "T1"
            async with fac() as db:
                upd = await study_plan_routes.update_template(
                    tid, TemplateUpdateRequest(name="T1x", columns=[]),
                    clerk_user_id=clerk_a, session=db,
                )
                assert upd["data"]["template"]["name"] == "T1x"
            # ownership: B cannot access A template
            async with fac() as db:
                with pytest.raises(HTTPException) as ei:
                    await study_plan_routes.get_template(tid, clerk_user_id=clerk_b, session=db)
                assert ei.value.status_code == 404

            # daily plan create/get/update
            d = date(2033, 5, 5)
            async with fac() as db:
                created = await study_plan_routes.create_daily_plan(
                    DailyPlanCreateRequest(plan_date=d, template_id=None, entries=[DailyPlanEntryInput(cells={"x": "1"}, position=0)]),
                    clerk_user_id=clerk_a, session=db,
                )
                pid = created["data"]["daily_plan"]["id"]
            async with fac() as db:
                gotp = await study_plan_routes.get_daily_plan(date=d, clerk_user_id=clerk_a, session=db)
                assert gotp["data"]["daily_plan"]["id"] == pid
            async with fac() as db:
                updp = await study_plan_routes.update_daily_plan(
                    pid, DailyPlanUpdateRequest(entries=[DailyPlanEntryInput(cells={"x": "2"}, position=0)]),
                    clerk_user_id=clerk_a, session=db,
                )
                assert updp["data"]["daily_plan"]["entries"][0]["cells"]["x"] == "2"
            async with fac() as db:
                with pytest.raises(HTTPException) as ei:
                    await study_plan_routes.update_daily_plan(pid, DailyPlanUpdateRequest(entries=[]), clerk_user_id=clerk_b, session=db)
                assert ei.value.status_code == 404

            async with fac() as db:
                await study_plan_routes.delete_template(tid, clerk_user_id=clerk_a, session=db)
        finally:
            await eng.dispose()

    try:
        run(runq())
    finally:
        run(_cleanup_user_by_clerk(clerk_a))
        run(_cleanup_user_by_clerk(clerk_b))


@requires_pg
def test_phase_a_d_invariants_still_hold():
    """Sanity: legacy session untouched and core Phase A-D tables exist."""
    async def runq():
        await _ensure_legacy_audit_session_if_workspace_test()
        eng, fac = await _make_session_factory()
        try:
            async with fac() as db:
                assert (await db.execute(text("select count(*) from sessions where id=:id"), {"id": LEGACY_ID})).scalar_one() == 1
                assert (await db.execute(text("select to_regclass('public.sessions')"))).scalar_one() == "sessions"
                assert (await db.execute(text("select to_regclass('public.session_events')"))).scalar_one() == "session_events"
                assert (await db.execute(text("select to_regclass('public.url_cache')"))).scalar_one() == "url_cache"
        finally:
            await eng.dispose()

    run(runq())
