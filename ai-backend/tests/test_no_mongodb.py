"""
Phase E — PostgreSQL is the sole persistence layer.

Guards that no active backend code imports or requires MongoDB/Motor.
Filesystem scan (not mocked): reads every `app/**/*.py` file and fails if
a MongoDB identifier is referenced.
"""

from __future__ import annotations

import sys
from pathlib import Path

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

BANNED = ("motor", "pymongo", "get_database", "get_collection",
          "Collections", "create_indexes", "close_database_connection",
          "mongodb_url", "MONGODB_URL", "AsyncIOMotorClient")


def test_no_mongodb_references_in_runtime_code():
    hits = []
    for path in sorted((AI_BACKEND / "app").rglob("*.py")):
        if "__pycache__" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        for symbol in BANNED:
            if symbol in text:
                hits.append(f"{path.relative_to(AI_BACKEND)}:{symbol}")
    assert hits == [], f"MongoDB references remain: {hits}"


def test_database_module_exposes_only_postgres_helpers():
    from app.core import database

    assert not hasattr(database, "get_database")
    assert not hasattr(database, "get_collection")
    assert not hasattr(database, "create_indexes")
    assert not hasattr(database, "close_database_connection")
    for name in ("get_async_engine", "get_async_session_factory", "get_db",
                 "check_postgresql_connectivity", "close_postgresql_connection"):
        assert callable(getattr(database, name)), name


def test_health_detailed_no_mongo_dependency():
    import inspect

    from app.api.routes import health as health_routes

    assert not hasattr(health_routes, "get_database")
    assert "get_database" not in inspect.getsource(health_routes)
    assert "mongo" not in inspect.getsource(health_routes).lower()
