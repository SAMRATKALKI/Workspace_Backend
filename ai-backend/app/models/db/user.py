"""
PostgreSQL ORM model for the WorkSpace `users` table.

Canonical internal identity linked to Clerk. Clerk user ID is unique but not
the internal primary key. No foreign key is added from existing sessions.
"""

import uuid
from datetime import datetime
from typing import List, Optional

from sqlalchemy import Boolean, String, func
from sqlalchemy.dialects.postgresql import TIMESTAMP, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .base import Base


class User(Base):
    """Internal application user linked to a verified Clerk identity."""

    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), primary_key=True, default=uuid.uuid4
    )
    clerk_user_id: Mapped[str] = mapped_column(
        String(255), nullable=False, unique=True, index=True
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
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=True, server_default="true"
    )

    user_profile: Mapped[Optional["UserProfile"]] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan"
    )
    academic_profile: Mapped[Optional["AcademicProfile"]] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan"
    )
    study_goal: Mapped[Optional["StudyGoal"]] = relationship(
        back_populates="user", uselist=False, cascade="all, delete-orphan"
    )
    study_plan_templates: Mapped[List["StudyPlanTemplate"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    daily_study_plans: Mapped[List["DailyStudyPlan"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    devices: Mapped[List["Device"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
    pairing_codes: Mapped[List["PairingCode"]] = relationship(
        back_populates="user", cascade="all, delete-orphan"
    )
