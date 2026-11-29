"""PostgreSQL repository for study plan templates and daily study plans."""

from __future__ import annotations

import uuid
from datetime import date, datetime, timedelta, timezone
from typing import List, Optional

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.db.daily_study_plan import DailyStudyPlan, DailyStudyPlanEntry
from app.models.db.study_plan_template import StudyPlanTemplate, TimetableColumn

# Reserved sentinel date: the web app stores the persistent timetable as the
# user's daily plan for this date (Workspace frontend
# client/modules/timetable/services/timetableService.js, SENTINEL_DATE =
# '1970-01-01'). The backend extension timetable fallback must read the same
# date so the popup shows the user's timetable instead of "no timetable".
PERSISTENT_TIMETABLE_SENTINEL_DATE = date(1970, 1, 1)


class StudyPlanTemplateRepository:
    @staticmethod
    async def count_by_user(session: AsyncSession, user_id: uuid.UUID) -> int:
        res = await session.execute(
            select(func.count()).select_from(StudyPlanTemplate).where(
                StudyPlanTemplate.user_id == user_id
            )
        )
        return int(res.scalar_one())

    @staticmethod
    async def create(
        session: AsyncSession, user_id: uuid.UUID, name: str
    ) -> StudyPlanTemplate:
        tpl = StudyPlanTemplate(user_id=user_id, name=name)
        session.add(tpl)
        await session.flush()
        return tpl

    @staticmethod
    async def list_by_user(
        session: AsyncSession, user_id: uuid.UUID
    ) -> List[StudyPlanTemplate]:
        res = await session.execute(
            select(StudyPlanTemplate)
            .where(StudyPlanTemplate.user_id == user_id)
            .options(selectinload(StudyPlanTemplate.columns))
            .order_by(StudyPlanTemplate.created_at.asc())
        )
        return list(res.scalars().all())

    @staticmethod
    async def get_by_id(
        session: AsyncSession, template_id: uuid.UUID
    ) -> Optional[StudyPlanTemplate]:
        res = await session.execute(
            select(StudyPlanTemplate)
            .where(StudyPlanTemplate.id == template_id)
            .options(selectinload(StudyPlanTemplate.columns))
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def delete(session: AsyncSession, template: StudyPlanTemplate) -> None:
        # Avoid lazy-loading relationships in async context; DB cascade handles children.
        await session.execute(
            delete(StudyPlanTemplate).where(StudyPlanTemplate.id == template.id)
        )
        await session.flush()

    @staticmethod
    async def replace_columns(
        session: AsyncSession, template: StudyPlanTemplate, columns: list[dict]
    ) -> None:
        # Delete existing columns without relying on lazy-loaded relationship collection.
        await session.execute(
            delete(TimetableColumn).where(TimetableColumn.template_id == template.id)
        )
        await session.flush()
        for c in columns:
            session.add(
                TimetableColumn(
                    template_id=template.id,
                    column_key=str(c.get("column_key") or c.get("key") or f"col_{c.get('position', 0)}"),
                    label=str(c.get("label") or "Column"),
                    position=int(c.get("position", 0)),
                    config=c.get("config"),
                )
            )
        await session.flush()


class DailyStudyPlanRepository:
    @staticmethod
    async def get_by_user_and_date(
        session: AsyncSession, user_id: uuid.UUID, plan_date: date
    ) -> Optional[DailyStudyPlan]:
        res = await session.execute(
            select(DailyStudyPlan)
            .where(
                DailyStudyPlan.user_id == user_id,
                DailyStudyPlan.plan_date == plan_date,
            )
            .options(selectinload(DailyStudyPlan.entries))
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def get_by_id(
        session: AsyncSession, plan_id: uuid.UUID
    ) -> Optional[DailyStudyPlan]:
        res = await session.execute(
            select(DailyStudyPlan)
            .where(DailyStudyPlan.id == plan_id)
            .options(selectinload(DailyStudyPlan.entries))
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def create(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        plan_date: date,
        template_id: Optional[uuid.UUID],
        columns_snapshot: Optional[list],
    ) -> DailyStudyPlan:
        plan = DailyStudyPlan(
            user_id=user_id,
            plan_date=plan_date,
            template_id=template_id,
            columns_snapshot=columns_snapshot,
        )
        session.add(plan)
        await session.flush()
        return plan

    @staticmethod
    async def replace_entries(
        session: AsyncSession, plan: DailyStudyPlan, entries: list[dict]
    ) -> None:
        await session.execute(
            delete(DailyStudyPlanEntry).where(DailyStudyPlanEntry.daily_plan_id == plan.id)
        )
        await session.flush()
        for e in entries:
            completed = bool(e.get("completed", False) or False)
            completed_at = e.get("completed_at")
            session.add(
                DailyStudyPlanEntry(
                    daily_plan_id=plan.id,
                    entry_type=e.get("entry_type"),
                    start_time=e.get("start_time"),
                    end_time=e.get("end_time"),
                    cells=e.get("cells") or {},
                    position=int(e.get("position", 0)),
                    # Preserve authoritative completion; omission must not reset to pending.
                    completed=completed,
                    completed_at=completed_at if completed else None,
                )
            )
        await session.flush()

    @staticmethod
    async def get_entry_by_id(
        session: AsyncSession, entry_id: uuid.UUID
    ) -> Optional[DailyStudyPlanEntry]:
        res = await session.execute(
            select(DailyStudyPlanEntry)
            .where(DailyStudyPlanEntry.id == entry_id)
            .options(selectinload(DailyStudyPlanEntry.daily_plan))
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def mark_study_block_completed(
        session: AsyncSession, entry_id: uuid.UUID
    ) -> None:
        """Mark a timetable study-block entry as completed (Phase G completion)."""
        res = await session.execute(
            select(DailyStudyPlanEntry).where(DailyStudyPlanEntry.id == entry_id)
        )
        entry = res.scalar_one_or_none()
        if entry is not None:
            entry.completed = True
            entry.completed_at = datetime.now(timezone.utc)
            await session.flush()

    @staticmethod
    async def delete_plans_older_than(
        session: AsyncSession, cutoff_date: date
    ) -> int:
        """Delete daily plans with plan_date < cutoff_date (entries cascade). Idempotent."""
        res = await session.execute(
            delete(DailyStudyPlan).where(DailyStudyPlan.plan_date < cutoff_date)
        )
        return int(res.rowcount or 0)

    @staticmethod
    def retention_cutoff(today_utc: date) -> date:
        """Keep today and previous 6 days => delete where plan_date < today - 6."""
        return today_utc - timedelta(days=6)
