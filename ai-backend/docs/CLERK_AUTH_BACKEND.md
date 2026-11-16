# Clerk Backend Authentication (FastAPI) — Configuration & Behavior

This document describes the backend Clerk JWT verification behavior implemented in `app/core/auth.py` and related auth dependencies/routes (e.g. `app/core/config.py`, `app/api/routes/session.py`).

## Required environment variables

- `CLERK_JWKS_URL` (required for Clerk-backed verification)
  - JWKS endpoint for the **same Clerk instance** used by the frontend.
  - Example (frontend dev instance): `https://<frontend-api-domain>/.well-known/jwks.json`
- `CLERK_JWT_ISSUER` (required for issuer validation when verifying Clerk tokens)
  - Expected `iss` claim value for tokens issued by that Clerk instance.
  - Example: `https://<frontend-api-domain>`
- `CLERK_JWT_AUDIENCE` (optional; configure only when required by evidence)
  - Expected `aud` claim/value when the application’s Clerk token configuration requires audience validation.
  - Do **not** invent/configure an arbitrary audience.

**Same-instance requirement:** Frontend Clerk publishable key/instance and backend `CLERK_JWKS_URL`/`CLERK_JWT_ISSUER` must refer to the same Clerk instance.

## JWT verification flow

1. Extract bearer token from `Authorization: Bearer <token>`.
2. Fetch JWKS from `CLERK_JWKS_URL` (async HTTP, bounded timeout) with in-memory caching (`JWKS_CACHE_TTL`, default 300s).
3. If token header contains `kid`, require a matching key in JWKS before decode (unknown `kid` fails verification path).
4. Verify token using `python-jose` against JWKS with:
   - signature verification enabled
   - `algorithms=["RS256"]`
   - `exp` verification enabled (required)
   - `nbf` verification enabled when claim is present
   - `iss` verification enabled when `CLERK_JWT_ISSUER` is configured
   - `aud` verification enabled only when `CLERK_JWT_AUDIENCE` is configured
5. Require authenticated identity claim `sub` to be a non-empty string; verified `sub` is the authoritative backend user identity.
6. On decode/verification/key-resolution failure (including unknown `kid`), perform **one forced JWKS refresh** and retry once (bounded) to tolerate key rotation/cold-cache cases; fail closed if verification still cannot be established.

No unverified JWT decoding is used for authentication.

## Audience (`aud`) validation decision (Steps 2–5 hardening)

- **Configured in backend env (current audit):** `CLERK_JWKS_URL`/`CLERK_JWT_ISSUER`/`CLERK_JWT_AUDIENCE` keys were not present in `ai-backend/.env` at audit time.
- **Frontend integration context:** frontend uses Clerk browser session token retrieval (`clerk.session.getToken()` without a custom token template in current implementation).
- **Evidence available in repository/config:** no authoritative repo evidence of a required API `aud` value for this application’s Clerk session tokens; no `CLERK_JWT_AUDIENCE` configured.
- **Evidence not available in this environment:** actual Clerk session JWT claim set for the live frontend instance (including presence/value of `aud`) and Clerk Dashboard/JWT template audience configuration were not inspected here.
- **Decision implemented:** `aud` validation remains **optional/not enforced unless `CLERK_JWT_AUDIENCE` is explicitly configured**. Absence of `aud` in a token does **not** cause rejection when audience validation is not configured.
- **Security implication:** without audience validation, tokens are validated by signature (RS256 + instance JWKS), issuer (when configured), `exp`/`nbf` (when present), and `sub`. If tokens for this app are issued for a specific audience, configure the exact expected `CLERK_JWT_AUDIENCE` and enable strict validation.

### Safe local inspection procedure for `aud` evidence (do not expose full token)
1. Sign in via the running frontend against the same Clerk instance.
2. In browser devtools (or a temporary local debug snippet) retrieve a session token from Clerk and decode **claims only locally** (e.g. base64url-decode JWT payload segment) without logging/printing the full token.
3. Record only: whether `aud` exists, its non-sensitive value/type (if any), and token template/context used.
4. Confirm against Clerk Dashboard JWT/session token configuration for the same instance.
5. If an audience is required, set `CLERK_JWT_AUDIENCE` to the exact expected value; otherwise leave unset.

## JWKS caching, rotation, and failure behavior

- **Cache:** in-memory JWKS cache with TTL (`JWKS_CACHE_TTL`, default 300s). Cached JWKS is reused within TTL to avoid unnecessary fetches on every request.
- **Expiry:** expired cache triggers refetch on next verification.
- **Key rotation / unknown `kid`:** if token `kid` is missing from cached JWKS or verification fails due to key-resolution issues, verification performs one forced JWKS refresh and retries once.
- **Unknown `kid` after bounded refresh:** rejected (401 on protected/auth-required paths).
- **JWKS unavailable / malformed / invalid key material:**
  - Verification **never** accepts unverified tokens.
  - On fetch/parse failure, implementation may return stale cached JWKS (if present) to allow safe verification when cached keys remain valid.
  - If no valid verification can be established (no cache, invalid/missing matching key, or decode failure), verification fails closed (token rejected).
- **Concurrency:** current implementation does not use a shared fetch lock; concurrent cold-cache/expired-cache verifications may cause duplicate JWKS fetches (bounded by request concurrency).

## Authenticated vs guest behavior

- **Authenticated requests:** require successfully verified Clerk JWT; backend identity is derived from verified `sub` only. Frontend-supplied user IDs are not trusted for identity/ownership.
- **Guest requests (no Authorization header):** allowed only where explicitly supported by existing route contracts (e.g. session guest/local flows).
- **Presented bearer token (Authorization header present):** token must be verified.
  - Valid token (and configured Clerk verification) → authenticated `sub`.
  - Malformed/invalid signature/expired/wrong issuer/unknown `kid`/unverifiable token → **401** (never downgraded to guest).
  - Token presented while Clerk is not configured/unverifiable → **401** (never downgraded to guest) for optional/guest-capable auth paths that receive credentials; protected dependencies may return 503 when auth is not configured and no safe verification is possible per existing behavior.
- **Protected endpoints (`get_current_user`) when Clerk not configured:** fail safely (503) rather than accepting unauthenticated access.

## Relevant auth dependencies/routes

- `get_current_user`: protected auth dependency (requires configured Clerk + verified token).
- `get_optional_user`: optional auth; rejects presented unverifiable/invalid tokens (401), including when Clerk unconfigured.
- `resolve_session_caller` (session routes): preserves no-token guest paths per contract but rejects presented bearer tokens when invalid/unverifiable or when Clerk is unconfigured.

## Development vs production

- Use separate Clerk instances/config per environment; keep frontend and backend aligned to the same instance.
- Never commit or log secrets, private keys, or JWTs.
- Enable/require audience validation only with evidence-based configuration for the target environment/token template.
- Ensure CORS/origins and deployment config allow frontend-to-backend authenticated requests for the environment.