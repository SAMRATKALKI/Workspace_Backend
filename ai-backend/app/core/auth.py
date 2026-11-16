"""
Authentication module for Clerk JWT verification.

This module handles JWT token verification, user authentication,
and provides authentication dependencies for FastAPI routes.
"""

import logging
import time
from typing import Optional, Dict, Any, Tuple

import httpx
from fastapi import Header, HTTPException
from jose import jwt, JWTError
from jose.exceptions import ExpiredSignatureError

from .config import get_settings

logger = logging.getLogger(__name__)

# Cache for JWKS keys: (jwks, expires_at_monotonic)
_jwks_cache: Optional[Dict[str, Any]] = None
_jwks_cache_expires_at: float = 0.0
_jwks_http_client: Optional[httpx.AsyncClient] = None


async def _get_jwks_http_client() -> httpx.AsyncClient:
    global _jwks_http_client
    is_closed = False
    if _jwks_http_client is not None:
        try:
            closed_attr = getattr(_jwks_http_client, "is_closed", None)
            if callable(closed_attr):
                is_closed = bool(closed_attr())
            elif closed_attr is not None:
                is_closed = bool(closed_attr)
        except Exception:
            is_closed = True
    if _jwks_http_client is None or is_closed:
        _jwks_http_client = httpx.AsyncClient(timeout=5.0)
    return _jwks_http_client


async def get_jwks(force_refresh: bool = False) -> Dict[str, Any]:
    """
    Fetch JSON Web Key Set (JWKS) from Clerk.

    Uses an async HTTP client, caches results for ``settings.jwks_cache_ttl``
    seconds, and supports forced refresh for key-rotation retries.
    """
    global _jwks_cache, _jwks_cache_expires_at

    settings = get_settings()
    now = time.monotonic()

    if (
        not force_refresh
        and _jwks_cache is not None
        and now < _jwks_cache_expires_at
    ):
        return _jwks_cache

    if not settings.clerk_jwks_url:
        logger.warning("⚠️ Clerk JWKS URL not configured")
        return {"keys": []}

    try:
        client = await _get_jwks_http_client()
        response = await client.get(settings.clerk_jwks_url)
        response.raise_for_status()
        jwks = response.json()
        if not isinstance(jwks, dict) or "keys" not in jwks:
            raise ValueError("Invalid JWKS payload")
        _jwks_cache = jwks
        _jwks_cache_expires_at = now + max(1, int(getattr(settings, "jwks_cache_ttl", 300) or 300))
        logger.debug("🔑 JWKS fetched/refreshed successfully")
        return jwks
    except Exception as e:
        logger.error("❌ Failed to fetch Clerk JWKS: %s", type(e).__name__)
        # Keep stale cache if present to reduce outage impact; caller may retry/refresh.
        if _jwks_cache is not None:
            return _jwks_cache
        return {"keys": []}


async def verify_clerk_token(authorization: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Verify Clerk JWT token from Authorization header.

    Returns decoded claims if valid, otherwise ``None``. On verification/key
    resolution issues, performs one forced JWKS refresh to tolerate key rotation.
    """
    if not authorization or not authorization.startswith("Bearer "):
        return None

    token = authorization.split(" ", 1)[1].strip()
    if not token:
        return None

    settings = get_settings()
    if not settings.clerk_jwks_url:
        return None

    # If token header specifies kid, require a matching JWKS key (bounded refresh handled below).
    try:
        unverified_header = jwt.get_unverified_header(token) or {}
    except Exception:
        unverified_header = {}
    token_kid = unverified_header.get("kid")

    def _decode(jwks: Dict[str, Any]) -> Dict[str, Any]:
        if token_kid:
            keys = jwks.get("keys") if isinstance(jwks, dict) else None
            if not isinstance(keys, list) or not any(isinstance(k, dict) and k.get("kid") == token_kid for k in keys):
                raise JWTError("Unknown signing key")

        audience_required = bool(settings.clerk_jwt_audience)
        issuer_required = bool(settings.clerk_jwt_issuer)
        options = {
            "verify_signature": True,
            "verify_aud": audience_required,
            "verify_iss": issuer_required,
            "verify_exp": True,
            "verify_nbf": True,
            "require_exp": True,
            # nbf/aud/sub are conditionally required; sub is validated explicitly below.
        }
        claims = jwt.decode(
            token,
            jwks,
            algorithms=["RS256"],
            audience=settings.clerk_jwt_audience if audience_required else None,
            issuer=settings.clerk_jwt_issuer if issuer_required else None,
            options=options,
        )

        # Authenticated identity must come from a verified, non-empty string sub claim.
        sub = claims.get("sub")
        if not isinstance(sub, str) or not sub.strip():
            raise JWTError("Invalid subject claim")

        return claims

    try:
        jwks = await get_jwks()
        claims = _decode(jwks)
        logger.debug("✅ JWT verified for user: %s", claims.get("sub"))
        return claims
    except (ExpiredSignatureError, JWTError) as e:
        # Retry once with refreshed JWKS for rotation/missing-kid/unknown-kid scenarios.
        try:
            jwks = await get_jwks(force_refresh=True)
            claims = _decode(jwks)
            logger.debug("✅ JWT verified after JWKS refresh for user: %s", claims.get("sub"))
            return claims
        except Exception:
            logger.debug("❌ JWT verification failed: %s", type(e).__name__)
            return None
    except Exception as e:
        logger.error("❌ Unexpected error during JWT verification: %s", type(e).__name__)
        return None


async def get_current_user(
    authorization: Optional[str] = Header(None, description="Bearer token for authentication")
) -> Dict[str, Any]:
    """
    FastAPI dependency for endpoints that require authenticated Clerk identity.

    Missing Clerk configuration is treated as a server configuration/auth
    readiness failure for protected endpoints (fail-safe; not silently public).
    """
    settings = get_settings()

    if not settings.clerk_jwks_url:
        logger.error("🔒 Protected endpoint requested but Clerk JWKS URL is not configured")
        raise HTTPException(
            status_code=503,
            detail="Authentication is not configured",
        )

    claims = await verify_clerk_token(authorization)

    if claims is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return claims


async def get_optional_user(
    authorization: Optional[str] = Header(None, description="Optional Bearer token")
) -> Optional[Dict[str, Any]]:
    """
    FastAPI dependency for optional authentication.

    Returns verified claims when a valid token is provided and Clerk is
    configured. Returns ``None`` when no token is provided.
    A presented bearer token is never silently downgraded to guest: invalid or
    unverifiable tokens are rejected (401), including when Clerk is not configured.
    """
    settings = get_settings()

    if not authorization:
        return None

    if not settings.clerk_jwks_url:
        # Token presented but verification cannot be established safely.
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    claims = await verify_clerk_token(authorization)
    if claims is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing authentication token",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return claims
