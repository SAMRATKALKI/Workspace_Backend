#!/usr/bin/env python3
"""
PostgreSQL Infrastructure Connectivity Test (WorkSpace Phase 2.2).

This is a minimal, isolated test for the PostgreSQL connection/session
infrastructure. It verifies the real connection chain:

    Settings (DATABASE_URL)
        ↓
    SQLAlchemy AsyncEngine
        ↓
    asyncpg
        ↓
    PostgreSQL (workspace database)
        ↓
    SELECT 1

No ORM models, tables, migrations or service layer are involved.

Run from the ai-backend directory:

    python test_postgres.py
"""

import asyncio

from sqlalchemy import text

from app.core.config import get_settings
from app.core.database import close_postgresql_connection, get_async_engine


async def run_select_one() -> int:
    """
    Execute a real `SELECT 1` query through the SQLAlchemy async engine.

    Returns:
        int: The scalar result of the query (expected: 1)
    """
    engine = get_async_engine()

    async with engine.connect() as connection:
        result = await connection.execute(text("SELECT 1"))
        value = result.scalar()

    return int(value)


async def main() -> None:
    engine = get_async_engine()

    try:
        value = await run_select_one()
        print(f"SELECT 1 returned: {value}")
        print("PostgreSQL connection: PASS")
        print("SELECT 1: PASS")
    finally:
        # Dispose the SQLAlchemy engine cleanly
        await close_postgresql_connection()


if __name__ == "__main__":
    asyncio.run(main())
