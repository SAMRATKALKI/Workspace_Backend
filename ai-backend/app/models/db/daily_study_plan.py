"""
PostgreSQL ORM models for date-specific daily study plans.

Daily plans are independent copies created from templates (or manually). Editing
a template must never change existing daily plans. Retention: keep today and
previous six UTC days (cleanup handled by an explicit maintenance service).
"""

import uuid
from datetime import date, datetime
from typing import Any, Dict, List, Optional

from sqlalchemy import Boolean, Date, ForeignKey, Integer, String, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB, TIMESTAMP, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base


class DailyStudyPlan(Base):
    """A user's study plan for a specific calendar date (one per user/date)."""

    __tablename__ = "daily_study_plans"
    __table_args__ = (
        UniqueConstraint("user_id", "plan_date", name="uq_daily_study_plan_user_date"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    template_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("study_plan_templates.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    plan_date: Mapped[date] = mapped_column(Date, nullable=False, index=True)
    columns_snapshot: Mapped[Optional[List[Dict[str, Any]]]] = mapped_column(
        JSONB, nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        TIMESTAMP(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    user: Mapped["User"] = relationship(back_populates="daily_study_plans")
    template: Mapped[Optional["StudyPlanTemplate"]] = relationship(
        back_populates="daily_plans"
    )
    entries: Mapped[List["DailyStudyPlanEntry"]] = relationship(
        back_populates="daily_plan",
        cascade="all, delete-orphan",
        order_by="DailyStudyPlanEntry.position",
    )


class DailyStudyPlanEntry(Base):
    """A row/entry in a daily study plan (independent task/cell data)."""

    __tablename__ = "daily_study_plan_entries"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    daily_plan_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("daily_study_plans.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    entry_type: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    start_time: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    end_time: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    cells: Mapped[Dict[str, Any]] = mapped_column(JSONB, nullable=False, default=dict)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Phase G: authoritative completion flags (marked via study-session end).
    completed: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    completed_at: Mapped[Optional[datetime]] = mapped_column(
        TIMESTAMP(timezone=True), nullable=True
    )

    daily_plan: Mapped["DailyStudyPlan"] = relationship(back_populates="entries")
