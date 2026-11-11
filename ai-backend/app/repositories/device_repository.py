"""PostgreSQL repository for devices and pairing codes."""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.db.device import Device
from app.models.db.pairing_code import PairingCode


class DeviceRepository:
    @staticmethod
    async def get_by_id(session: AsyncSession, device_id: uuid.UUID) -> Optional[Device]:
        res = await session.execute(select(Device).where(Device.id == device_id))
        return res.scalar_one_or_none()

    @staticmethod
    async def get_by_identifier(
        session: AsyncSession, device_identifier: str
    ) -> Optional[Device]:
        res = await session.execute(
            select(Device).where(Device.device_identifier == device_identifier)
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def create(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        device_identifier: str,
        device_name: Optional[str] = None,
        device_type: Optional[str] = None,
        status: str = "active",
    ) -> Device:
        device = Device(
            user_id=user_id,
            device_identifier=device_identifier,
            device_name=device_name,
            device_type=device_type,
            status=status,
        )
        session.add(device)
        await session.flush()
        return device


class PairingCodeRepository:
    @staticmethod
    async def create(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        code_hash: str,
        expires_at: datetime,
        device_id: Optional[uuid.UUID] = None,
    ) -> PairingCode:
        pc = PairingCode(
            user_id=user_id,
            device_id=device_id,
            code_hash=code_hash,
            expires_at=expires_at,
        )
        session.add(pc)
        await session.flush()
        return pc

    @staticmethod
    async def get_active_for_update_by_hash(
        session: AsyncSession, code_hash: str
    ) -> Optional[PairingCode]:
        """Lock matching unconsumed code row for atomic redemption."""
        now = datetime.now(timezone.utc)
        res = await session.execute(
            select(PairingCode)
            .where(
                PairingCode.code_hash == code_hash,
                PairingCode.consumed_at.is_(None),
                PairingCode.expires_at > now,
            )
            .with_for_update()
        )
        return res.scalar_one_or_none()

    @staticmethod
    async def mark_consumed(session: AsyncSession, pairing_code: PairingCode) -> None:
        pairing_code.consumed_at = datetime.now(timezone.utc)
        await session.flush()
