"""Profile/onboarding persistence and completion logic (Phase 5).

Uses existing tables: users, user_profiles, academic_profiles, study_goals.
PostgreSQL is the source of truth; completion is derived from persisted data.
"""

from __future__ import annotations

import math
from datetime import datetime, timezone
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.academic_profile import AcademicProfile
from app.models.db.study_goal import StudyGoal
from app.models.db.user import User
from app.models.db.user_profile import UserProfile
from app.repositories.user_repository import (
    AcademicProfileRepository,
    StudyGoalRepository,
    UserProfileRepository,
    UserRepository,
)

PREDEFINED_EXAMS = {"JEE", "NEET", "Placements", "College", "UPSC", "GovtExams"}
PREDEFINED_MOTIVATIONS = {"CrackExam", "ImproveGrades", "BuildConsistency", "SkillDev"}
PREDEFINED_TARGET_HOURS = {"2", "4", "6", "8"}
ALLOWED_STUDY_HOUR_BANDS = {"<1", "1–2", "2–4", "4–6", "6+", "1-2", "2-4", "4-6"}  # tolerate ascii dash
ALLOWED_PREFERRED_TIMES = {"Morning", "Afternoon", "Evening", "Night", "Flexible"}


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _normalize_study_hour_band(value: Optional[str]) -> Optional[str]:
    if value is None:
        return None
    v = str(value).strip()
    if not v:
        return None
    # normalize ascii dashes to en dash used by UI where applicable
    repl = v.replace("-", "–")
    return repl


def _coerce_target_daily_minutes(target_study_hours: Any) -> Optional[int]:
    if target_study_hours is None:
        return None
    if isinstance(target_study_hours, (int, float)):
        hours = float(target_study_hours)
    else:
        s = str(target_study_hours).strip()
        if not s:
            return None
        try:
            hours = float(s)
        except Exception:
            return None
    if not math.isfinite(hours):
        return None
    # UI allows 1-16 hours (custom can be decimal)
    if hours < 1 or hours > 16:
        return None
    minutes = int(round(hours * 60))
    return minutes if minutes > 0 else None


def _map_exam_fields(exam_target: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    if not exam_target:
        return None, None
    val = str(exam_target).strip()
    if not val:
        return None, None
    # If user selected predefined, store as exam_target and no custom.
    # If custom text, store exam_target='Other' and custom_exam_target=<text>
    # (supports existing schema without migration). Also handle legacy 'Other' marker safely.
    if val in PREDEFINED_EXAMS:
        return val, None
    if val == "Other":
        return "Other", None
    return "Other", val


def _map_motivation_fields(primary_motivation: Optional[str]) -> tuple[Optional[str], Optional[str]]:
    if not primary_motivation:
        return None, None
    val = str(primary_motivation).strip()
    if not val:
        return None, None
    if val in PREDEFINED_MOTIVATIONS:
        return val, None
    if val == "Other":
        return "Other", None
    return "Other", val


def _format_target_study_hours(target_daily_minutes: Optional[int]) -> Optional[str]:
    if not target_daily_minutes or target_daily_minutes <= 0:
        return None
    hours = target_daily_minutes / 60.0
    # Preserve integer-like values nicely
    if abs(hours - round(hours)) < 1e-9:
        return str(int(round(hours)))
    # trim trailing zeros
    s = f"{hours:.2f}".rstrip("0").rstrip(".")
    return s


def _compose_exam_target(exam_target: Optional[str], custom_exam_target: Optional[str]) -> Optional[str]:
    if custom_exam_target and str(custom_exam_target).strip():
        return str(custom_exam_target).strip()
    if exam_target and exam_target != "Other":
        return exam_target
    if exam_target == "Other" and custom_exam_target:
        return custom_exam_target
    return exam_target


def _compose_motivation(primary_motivation: Optional[str], custom_motivation: Optional[str]) -> Optional[str]:
    if custom_motivation and str(custom_motivation).strip():
        return str(custom_motivation).strip()
    if primary_motivation and primary_motivation != "Other":
        return primary_motivation
    if primary_motivation == "Other" and custom_motivation:
        return custom_motivation
    return primary_motivation


def serialize_profile(
    user: User,
    user_profile: Optional[UserProfile],
    academic_profile: Optional[AcademicProfile],
    study_goal: Optional[StudyGoal],
) -> dict[str, Any]:
    """Serialize persisted profile data to frontend onboarding-compatible shape."""
    exam_target = _compose_exam_target(
        academic_profile.exam_target if academic_profile else None,
        academic_profile.custom_exam_target if academic_profile else None,
    )
    motivation = _compose_motivation(
        study_goal.primary_motivation if study_goal else None,
        study_goal.custom_motivation if study_goal else None,
    )
    return {
        "name": user_profile.full_name if user_profile else None,
        "email": None,  # not stored in profile tables; frontend may fill from auth user
        "photo": user_profile.photo_url if user_profile else None,
        "age": user_profile.age if user_profile else None,
        "college": academic_profile.college if academic_profile else None,
        "course": academic_profile.course if academic_profile else None,
        "academicYear": academic_profile.academic_year if academic_profile else None,
        "examTarget": exam_target,
        "currentStudyHours": academic_profile.current_study_hours_band if academic_profile else None,
        "targetStudyHours": _format_target_study_hours(study_goal.target_daily_minutes if study_goal else None),
        "preferredStudyTime": study_goal.preferred_study_time if study_goal else None,
        "primaryMotivation": motivation,
    }


def compute_onboarding_status(
    user_profile: Optional[UserProfile],
    academic_profile: Optional[AcademicProfile],
    study_goal: Optional[StudyGoal],
) -> dict[str, Any]:
    """Backend-derived onboarding completion from persisted, validated data."""
    missing: list[str] = []

    name = (user_profile.full_name or "").strip() if user_profile and user_profile.full_name else ""
    age = user_profile.age if user_profile else None
    college = (academic_profile.college or "").strip() if academic_profile and academic_profile.college else ""
    course = (academic_profile.course or "").strip() if academic_profile and academic_profile.course else ""
    exam_target = _compose_exam_target(
        academic_profile.exam_target if academic_profile else None,
        academic_profile.custom_exam_target if academic_profile else None,
    )
    exam_target = (exam_target or "").strip()
    current_hours = (academic_profile.current_study_hours_band or "").strip() if academic_profile and academic_profile.current_study_hours_band else ""
    target_minutes = study_goal.target_daily_minutes if study_goal else None
    preferred_time = (study_goal.preferred_study_time or "").strip() if study_goal and study_goal.preferred_study_time else ""
    motivation = _compose_motivation(
        study_goal.primary_motivation if study_goal else None,
        study_goal.custom_motivation if study_goal else None,
    )
    motivation = (motivation or "").strip()

    if len(name) <= 1:
        missing.append("name")
    if age is None or not (13 <= int(age) <= 35):
        missing.append("age")
    if len(college) <= 1:
        missing.append("college")
    if len(course) <= 1:
        missing.append("course")
    if not exam_target or exam_target == "Other":
        missing.append("examTarget")
    if not current_hours:
        missing.append("currentStudyHours")
    if not isinstance(target_minutes, int) or target_minutes <= 0:
        missing.append("targetStudyHours")
    else:
        # keep in reasonable UI range (1-16h)
        hours = target_minutes / 60.0
        if hours < 1 or hours > 16:
            missing.append("targetStudyHours")
    if not preferred_time:
        missing.append("preferredStudyTime")
    if not motivation or motivation == "Other":
        missing.append("primaryMotivation")

    complete = len(missing) == 0
    return {
        "onboardingComplete": complete,
        "profileComplete": complete,  # compatibility alias
        "missingFields": missing,
    }


async def _load_profile_entities(session: AsyncSession, user_id):
    user_profile = await UserProfileRepository.get_by_user_id(session, user_id)
    academic_profile = await AcademicProfileRepository.get_by_user_id(session, user_id)
    study_goal = await StudyGoalRepository.get_by_user_id(session, user_id)
    return user_profile, academic_profile, study_goal


class ProfileService:
    @staticmethod
    async def resolve_user(session: AsyncSession, clerk_user_id: str) -> User:
        user = await UserRepository.get_or_create_by_clerk_user_id(session, clerk_user_id)
        await session.commit()
        await session.refresh(user)
        return user

    @staticmethod
    async def get_status(session: AsyncSession, *, clerk_user_id: str) -> dict[str, Any]:
        user = await ProfileService.resolve_user(session, clerk_user_id)
        user_profile, academic_profile, study_goal = await _load_profile_entities(session, user.id)
        status = compute_onboarding_status(user_profile, academic_profile, study_goal)
        return {
            **status,
            "user_id": str(user.id),
            "clerk_user_id": user.clerk_user_id,
        }

    @staticmethod
    async def get_me(session: AsyncSession, *, clerk_user_id: str) -> dict[str, Any]:
        user = await ProfileService.resolve_user(session, clerk_user_id)
        user_profile, academic_profile, study_goal = await _load_profile_entities(session, user.id)
        status = compute_onboarding_status(user_profile, academic_profile, study_goal)
        return {
            **status,
            "profile": serialize_profile(user, user_profile, academic_profile, study_goal),
            "user_id": str(user.id),
        }

    @staticmethod
    def _is_effectively_empty(payload: dict[str, Any]) -> bool:
        keys = [
            "name", "photo", "age", "college", "course", "academicYear", "examTarget",
            "currentStudyHours", "targetStudyHours", "preferredStudyTime", "primaryMotivation",
        ]
        for k in keys:
            v = payload.get(k)
            if v is None:
                continue
            if isinstance(v, str) and not v.strip():
                continue
            return False
        return True

    @staticmethod
    async def save_profile(
        session: AsyncSession,
        *,
        clerk_user_id: str,
        payload: dict[str, Any],
        allow_partial: bool = False,
        mode: str = "save",  # save|sync
    ) -> dict[str, Any]:
        """Persist profile/onboarding data. Idempotent upserts.

        mode='sync': used for local-storage migration; if backend already complete and
        payload would not improve data, do not overwrite. Empty payload never overwrites.
        """
        try:
            user = await UserRepository.get_or_create_by_clerk_user_id(session, clerk_user_id)
            await session.flush()

            existing_user_profile, existing_academic_profile, existing_study_goal = await _load_profile_entities(session, user.id)
            existing_status = compute_onboarding_status(existing_user_profile, existing_academic_profile, existing_study_goal)

            if ProfileService._is_effectively_empty(payload):
                if mode == "sync":
                    # no-op sync; never wipe existing data
                    await session.commit()
                    return await ProfileService.get_me(session, clerk_user_id=clerk_user_id)
                # explicit save with empty payload is invalid for onboarding completion
                from fastapi import HTTPException
                raise HTTPException(status_code=422, detail="Profile payload is empty")

            # For sync mode, never overwrite a complete, valid backend profile with partial/local data.
            if mode == "sync" and existing_status.get("onboardingComplete"):
                await session.commit()
                return await ProfileService.get_me(session, clerk_user_id=clerk_user_id)

            # Map payload -> tables (only set provided meaningful fields; preserve existing when syncing partial data)
            name = payload.get("name")
            photo = payload.get("photo")
            age = payload.get("age")
            college = payload.get("college")
            course = payload.get("course")
            academic_year = payload.get("academicYear")
            exam_target_raw = payload.get("examTarget")
            current_hours_raw = payload.get("currentStudyHours")
            target_hours_raw = payload.get("targetStudyHours")
            preferred_time = payload.get("preferredStudyTime")
            motivation_raw = payload.get("primaryMotivation")

            # Resolve values with sync-safe merge behavior
            def pick(new_val, existing_val):
                if mode == "sync":
                    if new_val is None:
                        return existing_val
                    if isinstance(new_val, str) and not new_val.strip():
                        return existing_val
                return new_val if new_val is not None else (existing_val if mode == "sync" else None)

            # User profile fields
            resolved_name = pick(name, existing_user_profile.full_name if existing_user_profile else None)
            resolved_photo = pick(photo, existing_user_profile.photo_url if existing_user_profile else None)
            resolved_age = pick(age, existing_user_profile.age if existing_user_profile else None)
            if resolved_age is not None:
                try:
                    resolved_age = int(resolved_age)
                except Exception:
                    resolved_age = existing_user_profile.age if existing_user_profile and mode == "sync" else None

            user_profile_fields = {}
            if resolved_name is not None:
                user_profile_fields["full_name"] = str(resolved_name).strip() or None
            if resolved_photo is not None:
                user_profile_fields["photo_url"] = str(resolved_photo).strip() or None
            if "full_name" in user_profile_fields or "photo_url" in user_profile_fields or resolved_age is not None or existing_user_profile is None:
                # set age + age_recorded_at when age is known/provided
                if resolved_age is not None:
                    user_profile_fields["age"] = resolved_age
                    if existing_user_profile is None or existing_user_profile.age != resolved_age or existing_user_profile.age_recorded_at is None:
                        user_profile_fields["age_recorded_at"] = _now_utc()
                elif existing_user_profile and existing_user_profile.age is not None:
                    # preserve
                    user_profile_fields.setdefault("age", existing_user_profile.age)
                    if existing_user_profile.age_recorded_at is not None:
                        user_profile_fields.setdefault("age_recorded_at", existing_user_profile.age_recorded_at)

            # Academic profile fields
            resolved_college = pick(college, existing_academic_profile.college if existing_academic_profile else None)
            resolved_course = pick(course, existing_academic_profile.course if existing_academic_profile else None)
            resolved_academic_year = pick(academic_year, existing_academic_profile.academic_year if existing_academic_profile else None)
            resolved_exam_input = pick(exam_target_raw, _compose_exam_target(
                existing_academic_profile.exam_target if existing_academic_profile else None,
                existing_academic_profile.custom_exam_target if existing_academic_profile else None,
            ))
            resolved_hours_band = pick(
                _normalize_study_hour_band(current_hours_raw) if current_hours_raw is not None else None,
                existing_academic_profile.current_study_hours_band if existing_academic_profile else None,
            )
            exam_target_val, custom_exam_val = _map_exam_fields(resolved_exam_input)

            academic_fields = {
                "college": str(resolved_college).strip() if isinstance(resolved_college, str) and resolved_college.strip() else (resolved_college if resolved_college is None else str(resolved_college)),
                "course": str(resolved_course).strip() if isinstance(resolved_course, str) and resolved_course.strip() else (resolved_course if resolved_course is None else str(resolved_course)),
                "academic_year": str(resolved_academic_year).strip() if isinstance(resolved_academic_year, str) and resolved_academic_year.strip() else (resolved_academic_year if resolved_academic_year is None else str(resolved_academic_year)),
                "exam_target": exam_target_val,
                "custom_exam_target": custom_exam_val,
                "current_study_hours_band": resolved_hours_band,
            }
            # In sync mode, avoid clobbering existing academic fields with None unless payload explicitly provided meaningful values
            if mode == "sync":
                for k, v in list(academic_fields.items()):
                    if v is None and existing_academic_profile is not None and getattr(existing_academic_profile, k) is not None:
                        academic_fields[k] = getattr(existing_academic_profile, k)

            # Study goal fields
            existing_target_minutes = existing_study_goal.target_daily_minutes if existing_study_goal else None
            coerced_target = _coerce_target_daily_minutes(target_hours_raw) if target_hours_raw is not None else None
            resolved_target_minutes = coerced_target if coerced_target is not None else (existing_target_minutes if mode == "sync" else None)

            resolved_preferred = pick(preferred_time, existing_study_goal.preferred_study_time if existing_study_goal else None)
            resolved_motivation_input = pick(motivation_raw, _compose_motivation(
                existing_study_goal.primary_motivation if existing_study_goal else None,
                existing_study_goal.custom_motivation if existing_study_goal else None,
            ))
            primary_motivation_val, custom_motivation_val = _map_motivation_fields(resolved_motivation_input)

            # Validation for explicit save (not partial sync)
            if not allow_partial and mode == "save":
                missing_or_invalid = []
                if not (isinstance(user_profile_fields.get("full_name"), str) and len(user_profile_fields.get("full_name", "").strip()) > 1):
                    missing_or_invalid.append("name")
                age_val = user_profile_fields.get("age", existing_user_profile.age if existing_user_profile else None)
                if age_val is None or not (13 <= int(age_val) <= 35):
                    missing_or_invalid.append("age")
                if not (isinstance(academic_fields.get("college"), str) and len(academic_fields.get("college", "").strip()) > 1):
                    missing_or_invalid.append("college")
                if not (isinstance(academic_fields.get("course"), str) and len(academic_fields.get("course", "").strip()) > 1):
                    missing_or_invalid.append("course")
                composed_exam = _compose_exam_target(academic_fields.get("exam_target"), academic_fields.get("custom_exam_target"))
                if not composed_exam or composed_exam == "Other":
                    missing_or_invalid.append("examTarget")
                if not academic_fields.get("current_study_hours_band"):
                    missing_or_invalid.append("currentStudyHours")
                if resolved_target_minutes is None or not (60 <= resolved_target_minutes <= 960):
                    missing_or_invalid.append("targetStudyHours")
                if not resolved_preferred:
                    missing_or_invalid.append("preferredStudyTime")
                composed_mot = _compose_motivation(primary_motivation_val, custom_motivation_val)
                if not composed_mot or composed_mot == "Other":
                    missing_or_invalid.append("primaryMotivation")
                if missing_or_invalid:
                    from fastapi import HTTPException
                    raise HTTPException(
                        status_code=422,
                        detail={"message": "Profile onboarding data is incomplete or invalid", "missingFields": sorted(set(missing_or_invalid))},
                    )

            # Persist upserts (only create/update study_goal when we have a valid target to satisfy DB constraint)
            if user_profile_fields:
                await UserProfileRepository.upsert(session, user.id, **user_profile_fields)

            # Always upsert academic profile if any meaningful academic value exists or record exists
            if any(v is not None for v in academic_fields.values()) or existing_academic_profile is not None:
                await AcademicProfileRepository.upsert(session, user.id, **academic_fields)

            if resolved_target_minutes is not None and resolved_target_minutes > 0:
                goal_fields = {
                    "target_daily_minutes": resolved_target_minutes,
                    "preferred_study_time": str(resolved_preferred).strip() if isinstance(resolved_preferred, str) and resolved_preferred.strip() else (resolved_preferred if resolved_preferred is None else str(resolved_preferred)),
                    "primary_motivation": primary_motivation_val,
                    "custom_motivation": custom_motivation_val,
                }
                if mode == "sync" and existing_study_goal is not None:
                    for k, v in list(goal_fields.items()):
                        if v is None and getattr(existing_study_goal, k) is not None:
                            goal_fields[k] = getattr(existing_study_goal, k)
                await StudyGoalRepository.upsert(session, user.id, **goal_fields)
            elif existing_study_goal is not None and (resolved_preferred is not None or motivation_raw is not None):
                # Update non-target fields without violating positive target constraint
                goal_fields = {
                    "target_daily_minutes": existing_study_goal.target_daily_minutes,
                    "preferred_study_time": str(resolved_preferred).strip() if isinstance(resolved_preferred, str) and resolved_preferred.strip() else (resolved_preferred if resolved_preferred is not None else existing_study_goal.preferred_study_time),
                    "primary_motivation": primary_motivation_val if primary_motivation_val is not None else existing_study_goal.primary_motivation,
                    "custom_motivation": custom_motivation_val if (motivation_raw is not None) else existing_study_goal.custom_motivation,
                }
                await StudyGoalRepository.upsert(session, user.id, **goal_fields)

            await session.commit()
            return await ProfileService.get_me(session, clerk_user_id=clerk_user_id)
        except Exception:
            await session.rollback()
            raise
