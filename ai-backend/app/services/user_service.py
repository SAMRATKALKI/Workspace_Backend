"""Service helpers for resolving internal users from verified Clerk identity."""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.user_repository import UserRepository


class UserService:
    @staticmethod
    async def get_or_create_internal_user(session: AsyncSession, clerk_user_id: str):
        """Idempotently resolve/create internal user for a verified Clerk sub."""
        if not clerk_user_id:
            raise ValueError("clerk_user_id is required")
        user = await UserRepository.get_or_create_by_clerk_user_id(
            session, clerk_user_id
        )
        await session.commit()
        # refresh to ensure id populated across drivers
        await session.refresh(user)
        return user
