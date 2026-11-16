"""Schemas for authenticated user profile/onboarding APIs (Phase 5)."""

from __future__ import annotations

from typing import Optional

from pydantic import BaseModel, Field, field_validator


class ProfileOnboardingPayload(BaseModel):
    """Canonical onboarding/profile payload persisted across existing Phase F tables.

    Field names align with existing frontend onboarding form data to allow safe
    mapping/synchronization from local `ws_profile` where present.
    """

    name: Optional[str] = Field(None, max_length=255)
    email: Optional[str] = Field(None, max_length=255)
    photo: Optional[str] = Field(None, max_length=1024)
    age: Optional[int] = Field(None, ge=0, le=120)
    college: Optional[str] = Field(None, max_length=255)
    course: Optional[str] = Field(None, max_length=255)
    academicYear: Optional[str] = Field(None, max_length=64)
    examTarget: Optional[str] = Field(None, max_length=255)
    currentStudyHours: Optional[str] = Field(None, max_length=64)
    targetStudyHours: Optional[str | int | float] = None
    preferredStudyTime: Optional[str] = Field(None, max_length=64)
    primaryMotivation: Optional[str] = Field(None, max_length=255)

    @field_validator("name", "email", "college", "course", "academicYear", "examTarget", "currentStudyHours", "preferredStudyTime", "primaryMotivation", mode="before")
    @classmethod
    def _strip_strings(cls, v):
        if isinstance(v, str):
            v = v.strip()
            return v if v != "" else None
        return v

    @field_validator("photo", mode="before")
    @classmethod
    def _strip_photo(cls, v):
        if isinstance(v, str):
            v = v.strip()
            return v if v != "" else None
        return v
