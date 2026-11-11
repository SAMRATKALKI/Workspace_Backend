"""Service logic for secure pairing code creation and redemption (no HTTP endpoints)."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.device_repository import DeviceRepository, PairingCodeRepository


def _hash_code(raw_code: str) -> str:
    # Hash high-entropy pairing code before storage (raw code never persisted/logged).
    return hashlib.sha256(raw_code.encode("utf-8")).hexdigest()


def generate_pairing_code() -> str:
    """Generate a cryptographically secure pairing code (shown once to caller)."""
    # Short human-transferrable but high-entropy code.
    return secrets.token_urlsafe(24)


class PairingService:
    @staticmethod
    async def create_pairing_code(
        session: AsyncSession,
        *,
        user_id: uuid.UUID,
        device_id: Optional[uuid.UUID] = None,
        ttl_seconds: int = 300,
    ) -> tuple[str, object]:
        """Create and persist a hashed pairing code. Returns (raw_code, pairing_code_row)."""
        if device_id is not None:
            device = await DeviceRepository.get_by_id(session, device_id)
            if device is None or device.user_id != user_id:
                raise HTTPException(status_code=404, detail="Device not found")
        raw_code = generate_pairing_code()
        code_hash = _hash_code(raw_code)
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=max(1, int(ttl_seconds)))
        try:
            row = await PairingCodeRepository.create(
                session,
                user_id=user_id,
                device_id=device_id,
                code_hash=code_hash,
                expires_at=expires_at,
            )
            await session.commit()
            await session.refresh(row)
            return raw_code, row
        except Exception:
            await session.rollback()
            raise

    @staticmethod
    async def redeem_pairing_code(
        session: AsyncSession,
        *,
        raw_code: str,
        user_id: uuid.UUID,
        device_id: Optional[uuid.UUID] = None,
    ):
        """Atomically redeem a pairing code (single-use, expiry/replay/concurrency safe)."""
        if not raw_code:
            raise HTTPException(status_code=400, detail="Pairing code is required")
        code_hash = _hash_code(raw_code)
        try:
            row = await PairingCodeRepository.get_active_for_update_by_hash(session, code_hash)
            if row is None:
                raise HTTPException(status_code=400, detail="Invalid or expired pairing code")
            # Cross-user pairing attempts must fail.
            if row.user_id != user_id:
                raise HTTPException(status_code=403, detail="Pairing code ownership mismatch")
            if device_id is not None:
                device = await DeviceRepository.get_by_id(session, device_id)
                if device is None or device.user_id != user_id:
                    raise HTTPException(status_code=404, detail="Device not found")
                row.device_id = device_id
            await PairingCodeRepository.mark_consumed(session, row)
            await session.commit()
            await session.refresh(row)
            return row
        except HTTPException:
            await session.rollback()
            raise
        except Exception:
            await session.rollback()
            raise
