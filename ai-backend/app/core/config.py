"""
Core configuration module for WorkSpace AI Backend.

This module handles all environment variables, settings, and application configuration.
Uses Pydantic for type-safe configuration management.
"""

from functools import lru_cache
from typing import List, Optional

from pydantic import Field, validator
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    """Application settings with environment variable support."""

    # ============================================================
    # Application
    # ============================================================

    app_name: str = "WorkSpace AI Backend"
    app_version: str = "1.0.0"
    debug: bool = False
    python_port: int = 8000

    # ============================================================
    # Database
    # ============================================================

    # PostgreSQL — sole persistence layer
    database_url: Optional[str] = None

    # ============================================================
    # Authentication (Clerk)
    # ============================================================

    clerk_jwks_url: Optional[str] = None
    clerk_jwt_audience: Optional[str] = None
    clerk_jwt_issuer: Optional[str] = None

    # ============================================================
    # CORS
    # ============================================================

    frontend_url: Optional[str] = None
    frontend_vercel_url: Optional[str] = None
    production_frontend_url: Optional[str] = None
    # Comma-separated explicit origins (e.g. chrome-extension://<id>) or JSON list
    chrome_extension_origins: List[str] = []
    # Focus scoring: hard max 95 + browser distraction penalty weight (configurable).
    focus_max_score: float = 95.0
    focus_points_per_unique_distraction: float = 1.0

    allowed_origins: List[str] = [
        "https://workspace-frontend-liard.vercel.app",
        "https://workspace-new-qlxm.onrender.com",
        "https://backend-workspace-vccb.onrender.com",
        "http://localhost:3000",
        "http://localhost:5000",
        "http://localhost:5001",
        "http://localhost:8000",
    ]

    # ============================================================
    # Educational Content
    # ============================================================

    default_edu_url: str = (
        "https://www.youtube.com/embed/?listType=playlist"
        "&list=PL-osiE80TeTs4UjLw5MM6OjgkjFeUxCYH"
    )

    # YouTube API Key (for Layer 2 classification)
    youtube_key: Optional[str] = None

    # ============================================================
    # Cache TTLs
    # ============================================================

    url_cache_ttl: int = 60
    jwks_cache_ttl: int = 300

    # ============================================================
    # Rate Limiting
    # ============================================================

    enable_rate_limiting: bool = True
    rate_limit_requests_per_minute: int = 100
    analysis_rate_limit_per_minute: int = 30
    auth_rate_limit_per_5min: int = 10

    # ============================================================
    # Logging
    # ============================================================

    log_level: str = "INFO"
    enable_request_logging: bool = False

    # ============================================================
    # Performance
    # ============================================================

    max_concurrent_analyses: int = 10
    analysis_timeout_seconds: int = 30

    # ============================================================
    # Security
    # ============================================================

    enable_cors: bool = True
    enable_auth: bool = True
    enable_debug_layer2_endpoint: bool = False

    # ============================================================
    # Study session lifecycle
    # ============================================================

    # Sessions expire at (start_time + planned duration) + this grace period,
    # measured with PostgreSQL server time. Marked completed, never deleted.
    session_expiry_grace_minutes: int = 15
    # Planned duration used when a session has no goal_minutes (generic starts
    # via POST /session/start, or study sessions without a timetable duration).
    session_default_duration_minutes: int = 60

    # ============================================================
    # Monitoring
    # ============================================================

    enable_metrics: bool = False
    metrics_port: Optional[int] = None

    # ============================================================
    # Validators
    # ============================================================

    @validator("chrome_extension_origins", pre=True)
    def assemble_chrome_extension_origins(cls, v):
        """Accept comma-separated string or list of explicit extension origins."""
        if v is None or v == "":
            return []
        if isinstance(v, str):
            items = [x.strip() for x in v.split(",")]
            return [x for x in items if x]
        if isinstance(v, list):
            return [str(x).strip() for x in v if str(x).strip()]
        return []

    @validator("allowed_origins", pre=True)
    def assemble_cors_origins(cls, v, values):
        """Combine explicit origins from configuration/environment."""
        origins = list(v) if v else []

        for key in ("frontend_url", "frontend_vercel_url", "production_frontend_url"):
            if values.get(key):
                origins.append(values[key])

        ext_origins = values.get("chrome_extension_origins") or []
        if isinstance(ext_origins, str):
            ext_origins = [x.strip() for x in ext_origins.split(",") if x.strip()]
        origins.extend([x for x in ext_origins if x])

        # Remove duplicates/empties while preserving order; keep only explicit origins
        seen = set()
        cleaned = []
        for origin in origins:
            if not origin:
                continue
            origin = str(origin).strip()
            if origin in seen:
                continue
            # Never allow wildcard origins with credentials/explicit policy
            if origin == "*":
                continue
            seen.add(origin)
            cleaned.append(origin)
        return cleaned

    # ============================================================
    # Pydantic Settings Configuration
    # ============================================================

    class Config:
        env_file = ".env"
        case_sensitive = False
        extra = "ignore"


@lru_cache()
def get_settings() -> Settings:
    """Get cached settings instance."""
    return Settings()
