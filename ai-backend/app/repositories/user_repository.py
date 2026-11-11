"""PostgreSQL repository for WorkSpace users and 1:1 profiles/goals."""

from __future__ import annotations

import uuid
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.academic_profile import AcademicProfile
from app.models.db.study_goal import StudyGoal
from app.models.db.user import User
from app.models.db.user_profile import UserProfile


class UserRepository:
    @staticmethod
    async def get_by_clerk_user_id(
        session: AsyncSession, clerk_user_id: str
    ) -> Optional[User]:
        res = await session.execute(
            select(User).where(User.clerk_user_id == clerk_user_id)
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def get_by_id(session: AsyncSession, user_id: uuid.UUID) -> Optional[User]:
        res = await session.execute(select(User).where(User.id == user_id))
        return res.scalar_one_or_none()

    @staticmethod
    async def get_by_id_for_update(
        session: AsyncSession, user_id: uuid.UUID
    ) -> Optional[User]:
        res = await session.execute(
            select(User).where(User.id == user_id).with_for_update()
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def create(session: AsyncSession, clerk_user_id: str) -> User:
        user = User(clerk_user_id=clerk_user_id)
        session.add(user)
        return user

    @staticmethod
    async def get_or_create_by_clerk_user_id(
        session: AsyncSession, clerk_user_id: str
    ) -> User:
        user = await UserRepository.get_by_clerk_user_id(session, clerk_user_id)
        if user is not None:
            return user
        user = User(clerk_user_id=clerk_user_id)
        session.add(user)
        await session.flush()
        return user


class UserProfileRepository:
    @staticmethod
    async def get_by_user_id(
        session: AsyncSession, user_id: uuid.UUID
    ) -> Optional[UserProfile]:
        res = await session.execute(
            select(UserProfile).where(UserProfile.user_id == user_id)
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def upsert(session: AsyncSession, user_id: uuid.UUID, **fields) -> UserProfile:
        profile = await UserProfileRepository.get_by_user_id(session, user_id)
        if profile is None:
            profile = UserProfile(user_id=user_id, **fields)
            session.add(profile)
        else:
            for k, v in fields.items():
                setattr(profile, k, v)
        await session.flush()
        return profile


class AcademicProfileRepository:
    @staticmethod
    async def get_by_user_id(
        session: AsyncSession, user_id: uuid.UUID
    ) -> Optional[AcademicProfile]:
        res = await session.execute(
            select(AcademicProfile).where(AcademicProfile.user_id == user_id)
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def upsert(
        session: AsyncSession, user_id: uuid.UUID, **fields
    ) -> AcademicProfile:
        profile = await AcademicProfileRepository.get_by_user_id(session, user_id)
        if profile is None:
            profile = AcademicProfile(user_id=user_id, **fields)
            session.add(profile)
        else:
            for k, v in fields.items():
                setattr(profile, k, v)
        await session.flush()
        return profile


class StudyGoalRepository:
    @staticmethod
    async def get_by_user_id(
        session: AsyncSession, user_id: uuid.UUID
    ) -> Optional[StudyGoal]:
        res = await session.execute(
            select(StudyGoal).where(StudyGoal.user_id == user_id)
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def upsert(session: AsyncSession, user_id: uuid.UUID, **fields) -> StudyGoal:
        goal = await StudyGoalRepository.get_by_user_id(session, user_id)
        if goal is None:
            goal = StudyGoal(user_id=user_id, **fields)
            session.add(goal)
        else:
            for k, v in fields.items():
                setattr(goal, k, v)
        await session.flush()
        return goal
