"""
Rate limiting middleware for WorkSpace AI Backend.

Provides per-endpoint and per-user rate limiting with configurable thresholds.
Uses in-memory storage for development. For production, use Redis-backed implementation.
"""

import time
import logging
from typing import Dict, Optional
from collections import defaultdict
from fastapi import Request, HTTPException
from starlette.middleware.base import BaseHTTPMiddleware
from .config import get_settings

logger = logging.getLogger(__name__)


class RateLimitMiddleware(BaseHTTPMiddleware):
    """
    Middleware for rate limiting incoming requests.

    Tracks request counts per client IP and enforces configurable limits:
    - Global rate limit (per minute)
    - Analysis rate limit (per minute)
    - Auth rate limit (per 5 minutes)

    In production, replace the in-memory store with Redis or similar.
    """

    def __init__(self, app):
        super().__init__(app)
        self.settings = get_settings()

        # In-memory rate limit stores
        # Maps: (client_key, minute_window) -> request_count
        self._global_requests: Dict[str, list] = defaultdict(list)
        self._analysis_requests: Dict[str, list] = defaultdict(list)
        self._auth_failures: Dict[str, list] = defaultdict(list)

    async def dispatch(self, request: Request, call_next):
        """
        Process request with rate limiting checks.

        Args:
            request: FastAPI request object
            call_next: Next middleware in chain

        Returns:
            HTTP response or 429 error if rate limited

        Raises:
            HTTPException: 429 if rate limit exceeded
        """
        settings = self.settings

        # If rate limiting is disabled, pass through
        if not settings.enable_rate_limiting:
            return await call_next(request)

        client_ip = self._get_client_ip(request)
        path = request.url.path
        method = request.method

        # Check global rate limit
        if self._is_rate_limited(
            client_ip,
            self._global_requests,
            settings.rate_limit_requests_per_minute,
            window_seconds=60
        ):
            logger.warning(f"🚫 Rate limit exceeded (global) for {client_ip}")
            raise HTTPException(
                status_code=429,
                detail={
                    "error": "Rate limit exceeded",
                    "type": "RATE_LIMIT_ERROR",
                    "limit": settings.rate_limit_requests_per_minute,
                    "window": "1 minute",
                    "timestamp": time.time()
                }
            )

        # Check analysis rate limit for /analyze endpoints
        if path.startswith("/analyze/"):
            if self._is_rate_limited(
                client_ip,
                self._analysis_requests,
                settings.analysis_rate_limit_per_minute,
                window_seconds=60
            ):
                logger.warning(f"🚫 Rate limit exceeded (analysis) for {client_ip} on {path}")
                raise HTTPException(
                    status_code=429,
                    detail={
                        "error": "Rate limit exceeded for analysis endpoints",
                        "type": "ANALYSIS_RATE_LIMIT_ERROR",
                        "limit": settings.analysis_rate_limit_per_minute,
                        "window": "1 minute",
                        "timestamp": time.time()
                    }
                )

        # Process request and check for auth failures
        response = await call_next(request)

        # Track auth failures (401/403 responses)
        if response.status_code in (401, 403):
            self._record_request(
                client_ip,
                self._auth_failures,
                settings.auth_rate_limit_per_5min,
                window_seconds=300
            )

            if self._is_rate_limited(
                client_ip,
                self._auth_failures,
                settings.auth_rate_limit_per_5min,
                window_seconds=300
            ):
                logger.warning(f"🚫 Rate limit exceeded (auth failures) for {client_ip}")
                raise HTTPException(
                    status_code=429,
                    detail={
                        "error": "Too many authentication failures",
                        "type": "AUTH_RATE_LIMIT_ERROR",
                        "limit": settings.auth_rate_limit_per_5min,
                        "window": "5 minutes",
                        "timestamp": time.time()
                    }
                )

        # Add rate limit headers to response
        response.headers["X-RateLimit-Limit"] = str(settings.rate_limit_requests_per_minute)

        return response

    def _get_client_ip(self, request: Request) -> str:
        """
        Extract client IP address from request.

        Args:
            request: FastAPI request object

        Returns:
            Client IP address
        """
        forwarded_for = request.headers.get("X-Forwarded-For")
        if forwarded_for:
            return forwarded_for.split(",")[0].strip()

        real_ip = request.headers.get("X-Real-IP")
        if real_ip:
            return real_ip

        return request.client.host if request.client else "unknown"

    def _record_request(
        self,
        key: str,
        store: Dict[str, list],
        limit: int,
        window_seconds: int
    ):
        """
        Record a request in the specified store and prune old entries.

        Args:
            key: Client identifier (e.g., IP address)
            store: The request tracking dictionary
            limit: Maximum requests allowed in window
            window_seconds: Time window in seconds
        """
        now = time.time()
        window_start = now - window_seconds

        # Remove expired entries
        store[key] = [t for t in store[key] if t > window_start]

        # Add current request
        store[key].append(now)

    def _is_rate_limited(
        self,
        key: str,
        store: Dict[str, list],
        limit: int,
        window_seconds: int
    ) -> bool:
        """
        Check if a client has exceeded the rate limit.

        Args:
            key: Client identifier (e.g., IP address)
            store: The request tracking dictionary
            limit: Maximum requests allowed in window
            window_seconds: Time window in seconds

        Returns:
            True if rate limit exceeded, False otherwise
        """
        now = time.time()
        window_start = now - window_seconds

        # Prune old entries
        store[key] = [t for t in store[key] if t > window_start]

        # Check if limit exceeded (including the current request)
        return len(store[key]) >= limit
