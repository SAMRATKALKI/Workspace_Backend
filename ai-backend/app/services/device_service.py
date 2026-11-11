"""Service logic for devices (schema/service support, no HTTP endpoints in Phase F)."""

from __future__ import annotations

import secrets
import uuid
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.device_repository import DeviceRepository


def generate_device_identifier() -> str:
    """Cryptographically random persistent installation identifier."""
    return f"dev_{secrets.token_urlsafe(32)}"


class DeviceService:
    @staticmethod
    async def register_device(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        device_identifier: Optional[str] = None,
        device_name: Optional[str] = None,
        device_type: Optional[str] = None,
    ):
        identifier = device_identifier or generate_device_identifier()
        try:
            device = await DeviceRepository.create(
                session,
                user_id=user_id,
                device_identifier=identifier,
                device_name=device_name,
                device_type=device_type,
                status="active",
            )
            await session.commit()
            await session.refresh(device)
            return device
        except IntegrityError:
            await session.rollback()
            # Global uniqueness: do not silently transfer between accounts.
            existing = await DeviceRepository.get_by_identifier(session, identifier)
            if existing and existing.user_id != user_id:
                raise HTTPException(
                    status_code=409,
                    detail="Device identifier already registered to another account",
                )
            raise HTTPException(status_code=409, detail="Device identifier already exists")
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def revoke_device(
        session: AsyncSession, *, user_id: uuid.UUID, device_id: uuid.UUID
    ):
        from datetime import datetime, timezone

        device = await DeviceRepository.get_by_id(session, device_id)
        if device is None or device.user_id != user_id:
            raise HTTPException(status_code=404, detail="Device not found")
        device.status = "revoked"
        device.revoked_at = datetime.now(timezone.utc)
        try:
            await session.commit()
            await session.refresh(device)
            return device
        except Exception:
            await session.rollback()
            raise
