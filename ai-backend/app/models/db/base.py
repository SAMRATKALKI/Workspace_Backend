"""
Shared declarative base for WorkSpace PostgreSQL ORM models.

Provides the single declarative base used by all SQLAlchemy 2.x ORM models
for the PostgreSQL persistence layer.
"""


from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Shared declarative base for WorkSpace SQLAlchemy models."""
