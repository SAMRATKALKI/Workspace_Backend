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
    PERSISTENT_TIMETABLE_SENTINEL_DATE,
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


    # ------------------------------------------------------------------
    # Extension timetable read (Phase G: timetable read for the popup)
    # ------------------------------------------------------------------

    @staticmethod
    def _time_to_minutes(value: Optional[str]) -> int:
        """Parse an 'HH:MM' string to minutes since midnight (0 when missing/malformed)."""
        if not value:
            return 0
        try:
            parts = str(value).split(":")
            hours = int(parts[0])
            minutes = int(parts[1]) if len(parts) > 1 else 0
            return max(0, hours * 60 + minutes)
        except (ValueError, IndexError):
            return 0

    @staticmethod
    def _entry_duration_minutes(start_time: Optional[str], end_time: Optional[str]) -> int:
        """Duration between an entry's 'HH:MM' start/end strings (0 when missing/malformed)."""
        if not start_time or not end_time:
            return 0
        return max(
            0,
            StudyPlanService._time_to_minutes(end_time)
            - StudyPlanService._time_to_minutes(start_time),
        )

    @staticmethod
    def serialize_timetable_subject(entry) -> str:
        """Best-effort subject text from a timetable entry's cells (web app contract: cells.work.value)."""
        cells = entry.cells if isinstance(entry.cells, dict) else {}
        subject = ""
        work = cells.get("work")
        if isinstance(work, dict) and isinstance(work.get("value"), str):
            subject = work["value"]
        elif isinstance(work, str):
            subject = work
        if not subject:
            for value in cells.values():
                candidate = value.get("value") if isinstance(value, dict) else value
                if isinstance(candidate, str) and candidate.strip():
                    subject = candidate
                    break
        return subject or ""

    @staticmethod
    def entry_duration_minutes(entry) -> int:
        """Duration between a timetable entry's 'HH:MM' start/end times (0 when missing/malformed)."""
        return StudyPlanService._entry_duration_minutes(
            entry.start_time, entry.end_time
        )

    @staticmethod
    def _serialize_timetable_block(entry) -> dict[str, Any]:
        """Serialize a study-block timetable entry for the extension popup selector."""
        start_time = entry.start_time or None
        end_time = entry.end_time or None
        completed = bool(getattr(entry, "completed", False) or False)
        return {
            "id": str(entry.id),
            "subject": StudyPlanService.serialize_timetable_subject(entry),
            "scheduled_start": start_time,
            "scheduled_end": end_time,
            "duration_minutes": StudyPlanService.entry_duration_minutes(entry),
            "completed": completed,
        }

    @staticmethod
    async def get_timetable_for_extension(
        session: AsyncSession, *, user_id: uuid.UUID
    ) -> dict[str, Any]:
        """Read the user's timetable for the extension popup's session selector.

        Retrieval precedence (existing contract):
          1. The user's plan for today (UTC), when one exists.
          2. The persistent timetable written by the web app (sentinel date),
             when no today plan exists.
          3. No timetable.

        Returns the serialized study blocks (``entry_type == "session"``),
        break entries, the first incomplete study block (``next_study_block``)
        and a ``has_timetable`` flag that is true only when the resolved plan
        contains at least one study block.
        """
        today = datetime.now(timezone.utc).date()
        plan = await DailyStudyPlanRepository.get_by_user_and_date(session, user_id, today)
        has_plan = plan is not None
        if plan is None:
            plan = await DailyStudyPlanRepository.get_by_user_and_date(
                session, user_id, PERSISTENT_TIMETABLE_SENTINEL_DATE
            )
            has_plan = plan is not None

        if plan is None:
            return {
                "has_timetable": False,
                "has_plan": False,
                "study_blocks": [],
                "breaks": [],
                "next_study_block": None,
            }

        entries = sorted(plan.entries or [], key=lambda e: (e.position or 0, str(e.id)))

        study_blocks: list[dict[str, Any]] = []
        for index, entry in enumerate(entries):
            if entry.entry_type != "session":
                continue
            block = StudyPlanService._serialize_timetable_block(entry)
            # Resolve the break that follows this study block in the sequence.
            break_after_id = None
            for following in entries[index + 1:]:
                if following.entry_type == "break":
                    break_after_id = str(following.id)
                    break
            block["break_after_id"] = break_after_id
            study_blocks.append(block)

        next_study_block = None
        for entry in entries:
            if entry.entry_type != "session":
                continue
            if not entry.completed:
                next_study_block = StudyPlanService._serialize_timetable_block(entry)
                break

        return {
            "has_timetable": len(study_blocks) > 0,
            "has_plan": has_plan,
            "study_blocks": study_blocks,
            "breaks": [
                {
                    "id": str(b.id),
                    "entry_type": b.entry_type,
                    "duration_minutes": StudyPlanService._entry_duration_minutes(
                        b.start_time, b.end_time
                    ),
                }
                for b in entries
                if b.entry_type == "break"
            ],
            "next_study_block": next_study_block,
        }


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
