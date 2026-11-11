"""Business logic for study plan templates and daily study plans."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timezone
from typing import Any, Optional

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.daily_study_plan import DailyStudyPlan
from app.models.db.study_plan_template import StudyPlanTemplate
from app.repositories.study_plan_repository import (
    DailyStudyPlanRepository,
    StudyPlanTemplateRepository,
)
from app.repositories.user_repository import UserRepository

MAX_TEMPLATES_PER_USER = 5


def _serialize_column(col) -> dict[str, Any]:
    return {
        "id": str(col.id),
        "column_key": col.column_key,
        "label": col.label,
        "position": col.position,
        "config": col.config,
    }


def _serialize_entry(entry) -> dict[str, Any]:
    return {
        "id": str(entry.id),
        "entry_type": entry.entry_type,
        "start_time": entry.start_time,
        "end_time": entry.end_time,
        "cells": entry.cells or {},
        "position": entry.position,
    }


def serialize_template(template: StudyPlanTemplate) -> dict[str, Any]:
    cols = sorted(template.columns, key=lambda c: c.position)
    return {
        "id": str(template.id),
        "user_id": str(template.user_id),
        "name": template.name,
        "created_at": template.created_at.isoformat() if template.created_at else None,
        "updated_at": template.updated_at.isoformat() if template.updated_at else None,
        "columns": [_serialize_column(c) for c in cols],
    }


def serialize_daily_plan(plan: DailyStudyPlan) -> dict[str, Any]:
    entries = sorted(plan.entries, key=lambda e: e.position)
    return {
        "id": str(plan.id),
        "user_id": str(plan.user_id),
        "template_id": str(plan.template_id) if plan.template_id else None,
        "plan_date": plan.plan_date.isoformat(),
        "columns_snapshot": plan.columns_snapshot or [],
        "created_at": plan.created_at.isoformat() if plan.created_at else None,
        "updated_at": plan.updated_at.isoformat() if plan.updated_at else None,
        "entries": [_serialize_entry(e) for e in entries],
    }


class StudyPlanService:
    @staticmethod
    async def _require_user_for_update(session: AsyncSession, user_id: uuid.UUID):
        user = await UserRepository.get_by_id_for_update(session, user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        return user

    @staticmethod
    async def create_template(
        session: AsyncSession, *, user_id: uuid.UUID, name: str, columns: list[dict]
    ) -> dict[str, Any]:
        try:
            await StudyPlanService._require_user_for_update(session, user_id)
            count = await StudyPlanTemplateRepository.count_by_user(session, user_id)
            if count >= MAX_TEMPLATES_PER_USER:
                raise HTTPException(
                    status_code=409,
                    detail=f"Maximum {MAX_TEMPLATES_PER_USER} templates per user",
                )
            template = await StudyPlanTemplateRepository.create(
                session, user_id=user_id, name=name
            )
            template_id = template.id
            await StudyPlanTemplateRepository.replace_columns(session, template, columns)
            await session.commit()
            session.expire_all()
            refreshed = await StudyPlanTemplateRepository.get_by_id(session, template_id)
            return serialize_template(refreshed)
        except HTTPException:
            await session.rollback()
            raise
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def list_templates(session: AsyncSession, *, user_id: uuid.UUID) -> list[dict]:
        templates = await StudyPlanTemplateRepository.list_by_user(session, user_id)
        return [serialize_template(t) for t in templates]

    @staticmethod
    async def get_template(
        session: AsyncSession, *, user_id: uuid.UUID, template_id: uuid.UUID
    ) -> dict[str, Any]:
        template = await StudyPlanTemplateRepository.get_by_id(session, template_id)
        if template is None or template.user_id != user_id:
            raise HTTPException(status_code=404, detail="Template not found")
        return serialize_template(template)

    @staticmethod
    async def update_template(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        template_id: uuid.UUID,
        name: Optional[str],
        columns: Optional[list[dict]],
    ) -> dict[str, Any]:
        try:
            template = await StudyPlanTemplateRepository.get_by_id(session, template_id)
            if template is None or template.user_id != user_id:
                raise HTTPException(status_code=404, detail="Template not found")
            tid = template.id
            if name is not None:
                template.name = name
            if columns is not None:
                await StudyPlanTemplateRepository.replace_columns(session, template, columns)
            await session.commit()
            session.expire_all()
            refreshed = await StudyPlanTemplateRepository.get_by_id(session, tid)
            return serialize_template(refreshed)
        except HTTPException:
            await session.rollback()
            raise
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def delete_template(
        session: AsyncSession, *, user_id: uuid.UUID, template_id: uuid.UUID
    ) -> None:
        try:
            template = await StudyPlanTemplateRepository.get_by_id(session, template_id)
            if template is None or template.user_id != user_id:
                raise HTTPException(status_code=404, detail="Template not found")
            await StudyPlanTemplateRepository.delete(session, template)
            await session.commit()
        except HTTPException:
            await session.rollback()
            raise
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def create_daily_plan(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        plan_date: date,
        template_id: Optional[uuid.UUID],
        entries: list[dict],
    ) -> dict[str, Any]:
        try:
            await StudyPlanService._require_user_for_update(session, user_id)
            existing = await DailyStudyPlanRepository.get_by_user_and_date(
                session, user_id, plan_date
            )
            if existing is not None:
                raise HTTPException(
                    status_code=409, detail="Daily plan already exists for this date"
                )

            columns_snapshot = []
            resolved_template_id = None
            if template_id is not None:
                template = await StudyPlanTemplateRepository.get_by_id(session, template_id)
                if template is None or template.user_id != user_id:
                    raise HTTPException(status_code=404, detail="Template not found")
                resolved_template_id = template.id
                cols = sorted(template.columns, key=lambda c: c.position)
                columns_snapshot = [_serialize_column(c) for c in cols]

            plan = await DailyStudyPlanRepository.create(
                session,
                user_id=user_id,
                plan_date=plan_date,
                template_id=resolved_template_id,
                columns_snapshot=columns_snapshot,
            )
            plan_id = plan.id
            await DailyStudyPlanRepository.replace_entries(session, plan, entries)
            await session.commit()
            session.expire_all()
            refreshed = await DailyStudyPlanRepository.get_by_id(session, plan_id)
            return serialize_daily_plan(refreshed)
        except IntegrityError:
            await session.rollback()
            raise HTTPException(
                status_code=409, detail="Daily plan already exists for this date"
            )
        except HTTPException:
            await session.rollback()
            raise
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def get_daily_plan_by_date(
        session: AsyncSession, *, user_id: uuid.UUID, plan_date: date
    ) -> dict[str, Any]:
        plan = await DailyStudyPlanRepository.get_by_user_and_date(
            session, user_id, plan_date
        )
        if plan is None:
            raise HTTPException(status_code=404, detail="Daily plan not found")
        return serialize_daily_plan(plan)

    @staticmethod
    async def update_daily_plan(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        plan_id: uuid.UUID,
        entries: Optional[list[dict]],
    ) -> dict[str, Any]:
        try:
            plan = await DailyStudyPlanRepository.get_by_id(session, plan_id)
            if plan is None or plan.user_id != user_id:
                raise HTTPException(status_code=404, detail="Daily plan not found")
            pid = plan.id
            if entries is not None:
                await DailyStudyPlanRepository.replace_entries(session, plan, entries)
            await session.commit()
            session.expire_all()
            refreshed = await DailyStudyPlanRepository.get_by_id(session, pid)
            return serialize_daily_plan(refreshed)
        except HTTPException:
            await session.rollback()
            raise
        except Exception:
            await session.rollback()
            raise


class RetentionService:
    @staticmethod
    async def cleanup_daily_plans_rolling_7_days(
        session: AsyncSession, *, today_utc: Optional[date] = None
    ) -> dict[str, Any]:
        """Explicit maintenance operation. Idempotent. Deletes plans with plan_date < today-6 (UTC).

        Never deletes templates or Phase A-D tables. Entries cascade via FK.
        """
        today = today_utc or datetime.now(timezone.utc).date()
        cutoff = DailyStudyPlanRepository.retention_cutoff(today)
        try:
            deleted = await DailyStudyPlanRepository.delete_plans_older_than(session, cutoff)
            await session.commit()
            return {
                "today_utc": today.isoformat(),
                "cutoff_exclusive_before": cutoff.isoformat(),
                "deleted_daily_plans": deleted,
            }
        except Exception:
            await session.rollback()
            raise
