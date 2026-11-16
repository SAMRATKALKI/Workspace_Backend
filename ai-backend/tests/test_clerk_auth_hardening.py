"""
Clerk auth hardening tests (Steps 2-5): claim validation (nbf/sub/audience behavior),
JWKS caching/rotation/unknown-kid/failure behavior, and guest-capable invalid-token handling.

Deterministic RSA keys and controlled JWKS fixtures/transports only. No live Clerk dependency.
No complete JWTs or secrets are printed.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import sys
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, Optional

import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import httpx
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jose import jwt
from jose.utils import base64url_encode

AI_BACKEND = Path(__file__).resolve().parents[1]
if str(AI_BACKEND) not in sys.path:
    sys.path.insert(0, str(AI_BACKEND))

# Ensure settings/auth pick up env overrides in this test module.
from app.core.config import get_settings  # noqa: E402
try:
    get_settings.cache_clear()
except Exception:
    pass

import app.core.auth as auth_core  # noqa: E402
import app.api.routes.session as session_routes  # noqa: E402
from app.main import app  # noqa: E402

ISSUER = "https://clerk.test/issuer"
AUDIENCE = "workspace-test-audience"
JWKS_URL = "https://clerk.test/.well-known/jwks.json"


def run(coro):
    return asyncio.run(coro)


# --- Deterministic RSA keys / JWKS helpers ---

def _gen_key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    priv_pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    return key, priv_pem


_RSA1, _PRIV1 = _gen_key_pair()
_RSA2, _PRIV2 = _gen_key_pair()


def _jwks_for_key(key, kid: str) -> Dict[str, Any]:
    pub = key.public_key().public_numbers()
    n = base64url_encode(pub.n.to_bytes((pub.n.bit_length() + 7) // 8, "big")).decode()
    e = base64url_encode(pub.e.to_bytes((pub.e.bit_length() + 7) // 8, "big")).decode()
    return {"keys": [{"kty": "RSA", "use": "sig", "kid": kid, "alg": "RS256", "n": n, "e": e}]}


JWKS_K1 = _jwks_for_key(_RSA1, "kid-1")
JWKS_K2 = _jwks_for_key(_RSA2, "kid-2")


def _make_token(
    *,
    sub: Any = "user_hardening",
    kid: str = "kid-1",
    key_pem=_PRIV1,
    issuer: Optional[str] = ISSUER,
    audience: Optional[Any] = AUDIENCE,
    exp: Optional[int] = None,
    nbf: Optional[int] = None,
    include_sub: bool = True,
    include_nbf: bool = True,
    include_aud: bool = True,
    now: Optional[int] = None,
) -> str:
    now_i = int(time.time()) if now is None else int(now)
    claims: Dict[str, Any] = {
        "iat": now_i - 30,
        "exp": (now_i + 300) if exp is None else exp,
    }
    if include_nbf:
        claims["nbf"] = (now_i - 30) if nbf is None else nbf
    if include_sub:
        claims["sub"] = sub
    if issuer is not None:
        claims["iss"] = issuer
    if include_aud and audience is not None:
        claims["aud"] = audience
    headers = {"kid": kid, "alg": "RS256", "typ": "JWT"}
    return jwt.encode(claims, key_pem, algorithm="RS256", headers=headers)


@asynccontextmanager
async def _http_client():
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client


async def _reset_auth_globals():
    try:
        if auth_core._jwks_http_client and not auth_core._jwks_http_client.is_closed:
            await auth_core._jwks_http_client.aclose()
    except Exception:
        pass
    auth_core._jwks_http_client = None
    auth_core._jwks_cache = None
    auth_core._jwks_cache_expires_at = 0.0


@asynccontextmanager
async def _auth_env(
    *,
    jwks_url: Optional[str] = JWKS_URL,
    issuer: Optional[str] = ISSUER,
    audience: Optional[str] = AUDIENCE,
    patch_get_jwks: Optional[Any] = None,
):
    orig_env = {
        "CLERK_JWKS_URL": os.environ.get("CLERK_JWKS_URL"),
        "CLERK_JWT_ISSUER": os.environ.get("CLERK_JWT_ISSUER"),
        "CLERK_JWT_AUDIENCE": os.environ.get("CLERK_JWT_AUDIENCE"),
    }
    orig_get_jwks = auth_core.get_jwks
    orig_verify_route = session_routes.verify_clerk_token

    def _set(name, val):
        if val is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = val

    _set("CLERK_JWKS_URL", jwks_url)
    _set("CLERK_JWT_ISSUER", issuer)
    _set("CLERK_JWT_AUDIENCE", audience)
    try:
        get_settings.cache_clear()
    except Exception:
        pass

    # Keep session route using real auth_core verification logic.
    session_routes.verify_clerk_token = auth_core.verify_clerk_token
    if patch_get_jwks is not None:
        auth_core.get_jwks = patch_get_jwks
    await _reset_auth_globals()
    try:
        yield
    finally:
        for k, v in orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        auth_core.get_jwks = orig_get_jwks
        session_routes.verify_clerk_token = orig_verify_route
        try:
            get_settings.cache_clear()
        except Exception:
            pass
        await _reset_auth_globals()


# ---------------- Claim validation (nbf/sub/audience behavior) ----------------

def test_verify_claims_valid_nbf_and_sub_with_controlled_jwks():
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        async with _auth_env(patch_get_jwks=fake_get_jwks):
            token = _make_token(sub="user_ok", nbf=int(time.time()) - 60, include_nbf=True)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is not None
            assert claims.get("sub") == "user_ok"

    run(scenario())


def test_verify_rejects_future_nbf():
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        async with _auth_env(patch_get_jwks=fake_get_jwks):
            token = _make_token(nbf=int(time.time()) + 3600)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None

    run(scenario())


def test_verify_accepts_missing_nbf_when_optional():
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        async with _auth_env(patch_get_jwks=fake_get_jwks):
            token = _make_token(include_nbf=False)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is not None
            assert claims.get("sub") == "user_hardening"

    run(scenario())


def test_verify_rejects_expired_exp():
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        async with _auth_env(patch_get_jwks=fake_get_jwks):
            token = _make_token(exp=int(time.time()) - 120)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None

    run(scenario())


@pytest.mark.parametrize("sub_value,include_sub", [
    ("", True),
    ("   ", True),
    (None, True),
    (123, True),
    (None, False),
])
def test_verify_rejects_missing_empty_null_or_non_string_sub(sub_value, include_sub):
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        async with _auth_env(patch_get_jwks=fake_get_jwks):
            token = _make_token(sub=sub_value, include_sub=include_sub)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None

    run(scenario())


def test_verify_accepts_token_without_aud_when_audience_not_required_configured():
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        # Audience validation not configured -> token without aud must not be rejected for aud.
        async with _auth_env(audience=None, patch_get_jwks=fake_get_jwks):
            token = _make_token(include_aud=False, audience=None)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is not None
            assert claims.get("sub") == "user_hardening"

    run(scenario())


# ---------------- Guest-capable routes: invalid token never downgrades ----------------

def test_session_routes_reject_presented_token_when_clerk_unconfigured_and_allow_no_token_guest_path():
    async def scenario():
        async with _auth_env(jwks_url=None, issuer=None, audience=None), _http_client() as client:
            # No token -> local/guest path preserved for guest-capable endpoints.
            r_focus = await client.get("/session/focus/current")
            assert r_focus.status_code == 200

            # Presented bearer token while unconfigured -> must be rejected (never guest downgrade).
            bad = {"Authorization": "Bearer invalid.presented.token"}
            r1 = await client.post("/session/start", json={"subject": "HARDEN", "goal_minutes": 5}, headers=bad)
            r2 = await client.get("/session/focus/current", headers=bad)
            r3 = await client.get("/session/user/guest", headers=bad)
            r4 = await client.get("/session/session_any", headers=bad)
            assert r1.status_code == 401
            assert r2.status_code == 401
            assert r3.status_code == 401
            assert r4.status_code == 401

    run(scenario())


def test_optional_auth_endpoint_rejects_presented_token_when_clerk_unconfigured():
    async def scenario():
        async with _auth_env(jwks_url=None, issuer=None, audience=None), _http_client() as client:
            anon = await client.get("/intelligent-assistant/motivation")
            assert anon.status_code == 200
            bad = await client.get("/intelligent-assistant/motivation", headers={"Authorization": "Bearer bad"})
            assert bad.status_code == 401

    run(scenario())


# ---------------- JWKS caching / rotation / unknown kid / failures (production fetch path) ----------------

class _JWKSState:
    def __init__(self):
        self.calls = 0
        self.status = 200
        self.payload: Dict[str, Any] = JWKS_K1
        self.body: Optional[bytes] = None
        self.delay_s: float = 0.0
        self.fail: bool = False

    @property
    def calls_count(self) -> int:
        return self.calls


@asynccontextmanager
async def _jwks_http_server(state: _JWKSState):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            state.calls += 1
            if state.delay_s:
                time.sleep(state.delay_s)
            if state.fail:
                # Simulate unreachable/unhealthy endpoint by closing abruptly.
                try:
                    self.connection.close()
                except Exception:
                    pass
                return
            body = state.body if state.body is not None else json.dumps(state.payload).encode("utf-8")
            self.send_response(state.status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, fmt, *args):
            return  # keep test output clean

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address
    url = f"http://{host}:{port}/.well-known/jwks.json"
    try:
        yield url
    finally:
        server.shutdown()
        server.server_close()
        thread.join(timeout=2)


def test_jwks_caching_reuses_fetch_within_ttl():
    async def scenario():
        state = _JWKSState()
        state.payload = JWKS_K1
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            t = _make_token()
            claims1 = await auth_core.verify_clerk_token(f"Bearer {t}")
            assert claims1 is not None
            assert state.calls == 1

            claims2 = await auth_core.verify_clerk_token(f"Bearer {t}")
            assert claims2 is not None
            assert state.calls == 1  # cached JWKS reused within TTL

    run(scenario())


def test_jwks_cache_expiry_triggers_refetch():
    async def scenario():
        state = _JWKSState()
        state.payload = JWKS_K1
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            t = _make_token()
            claims1 = await auth_core.verify_clerk_token(f"Bearer {t}")
            assert claims1 is not None
            assert state.calls == 1

            # Force cache expiry deterministically (TTL-based refetch path)
            auth_core._jwks_cache_expires_at = 0.0
            claims2 = await auth_core.verify_clerk_token(f"Bearer {t}")
            assert claims2 is not None
            assert state.calls == 2

    run(scenario())


def test_jwks_key_rotation_refreshes_and_verifies_new_kid_without_restart():
    async def scenario():
        state = _JWKSState()
        state.payload = JWKS_K1
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            t1 = _make_token(sub="user_k1", kid="kid-1", key_pem=_PRIV1)
            c1 = await auth_core.verify_clerk_token(f"Bearer {t1}")
            assert c1 is not None and c1.get("sub") == "user_k1"

            # Rotate upstream keys; unknown kid should trigger bounded forced refresh and succeed.
            state.payload = JWKS_K2
            t2 = _make_token(sub="user_k2", kid="kid-2", key_pem=_PRIV2)
            c2 = await auth_core.verify_clerk_token(f"Bearer {t2}")
            assert c2 is not None and c2.get("sub") == "user_k2"

    run(scenario())


def test_unknown_kid_triggers_bounded_refresh_and_rejected_if_still_unknown():
    async def scenario():
        state = _JWKSState()
        state.payload = JWKS_K1
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            before = state.calls
            token = _make_token(kid="kid-missing", key_pem=_PRIV1)
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None
            # One initial fetch (cache miss) + one forced refresh retry = bounded.
            assert state.calls - before == 2

    run(scenario())


def test_jwks_unavailable_with_no_cache_fails_closed():
    async def scenario():
        state = _JWKSState()
        state.fail = True
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            token = _make_token()
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None

    run(scenario())


def test_jwks_unavailable_with_valid_cached_keys_allows_safe_verification_and_rotation_fails_closed():
    async def scenario():
        state = _JWKSState()
        state.payload = JWKS_K1
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            t1 = _make_token(sub="cached_ok", kid="kid-1", key_pem=_PRIV1)
            c1 = await auth_core.verify_clerk_token(f"Bearer {t1}")
            assert c1 is not None

            # JWKS endpoint becomes unavailable; stale cached key may still verify existing-kid token.
            state.fail = True
            auth_core._jwks_cache_expires_at = 0.0  # force refresh attempt path
            c_cached = await auth_core.verify_clerk_token(f"Bearer {t1}")
            assert c_cached is not None and c_cached.get("sub") == "cached_ok"

            # Rotated/new-kid token cannot be verified without refreshed JWKS -> fail closed.
            t2 = _make_token(sub="rotated", kid="kid-2", key_pem=_PRIV2)
            c_rot = await auth_core.verify_clerk_token(f"Bearer {t2}")
            assert c_rot is None

    run(scenario())


def test_malformed_jwks_response_fails_closed():
    async def scenario():
        state = _JWKSState()
        state.body = b"not-json"
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            token = _make_token()
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None

    run(scenario())


def test_invalid_jwks_key_material_fails_closed():
    async def scenario():
        state = _JWKSState()
        state.payload = {"keys": [{"kty": "RSA", "use": "sig", "kid": "kid-1", "alg": "RS256", "n": "!!!", "e": "AQAB"}]}
        async with _jwks_http_server(state) as jwks_url, _auth_env(jwks_url=jwks_url, issuer=ISSUER, audience=AUDIENCE):
            token = _make_token()
            claims = await auth_core.verify_clerk_token(f"Bearer {token}")
            assert claims is None

    run(scenario())


def test_get_current_user_rejects_missing_sub_claim_after_decode():
    async def scenario():
        async def fake_get_jwks(force_refresh: bool = False):
            return JWKS_K1
        async with _auth_env(patch_get_jwks=fake_get_jwks), _http_client() as client:
            token = _make_token(include_sub=False)
            # Use metrics endpoint behavior if available; fallback to /study-plans/templates (protected)
            r = await client.get("/study-plans/templates", headers={"Authorization": f"Bearer {token}"})
            assert r.status_code == 401

    run(scenario())
