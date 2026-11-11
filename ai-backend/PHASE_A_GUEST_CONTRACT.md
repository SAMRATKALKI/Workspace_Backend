# WorkSpace — Phase A Guest Ownership Contract (PROPOSAL — awaiting approval)

**Status:** NOT IMPLEMENTED. This document captures the ambiguity identified during
inspection. No backend code has been modified.

---

## 1. The ambiguity

`POST /session/start` derives the owner like this (`app/api/routes/session.py:50-52`):

```python
user_id = current_user.get("sub") if current_user else request.user_id
if not user_id:
    user_id = "guest"
```

So an unauthenticated caller can start a session under **any** `user_id`, including
one belonging to another person, or let it fall back to the shared literal `"guest"`.

`GET /session/{id}`, `PUT /session/{id}/end` and `GET /session/user/{id}` then call
`current_user.get("sub")` unconditionally. With Clerk unconfigured,
`get_current_user()` returns `None` (auth.py:119-121) → `AttributeError` → HTTP 500.

The obvious "fix" — `current_user.get("sub") if current_user else request.user_id` — would mean
**any caller can read or end any session by knowing its ID**, because the client
supplies the identity it is checked against. That fails the task's requirement:

> Do not trust an arbitrary client-supplied user ID as proof of ownership.

There is a second, structural problem: `"guest"` is a **shared literal**. If every
unauthenticated caller owns sessions as `"guest"`, they are all co-owners of each
other's sessions. There is no per-device identity to separate them.

---

## 2. Current broken state (verified)

| Endpoint | Clerk unset | Result |
|---|---|---|
| `POST /session/start` | 200, row committed | works |
| `GET /session/{id}` | `None.get` | **500** |
| `PUT /session/{id}/end` | `None.get` | **500** |
| `GET /session/user/{id}` | `None.get` | **500** |

Existing PostgreSQL data shows exactly this mix of owners:

```
guest                 1
test_user_day2        2
test_user_day2_final  1
```

---

## 3. Candidate contracts

### Option 1 — Shared guest identity (simplest, weakest)
Unauthenticated callers all own `"guest"`. Ownership check becomes
`requested_user == (current_user.sub if current_user else "guest")`.
- Guest sessions become readable/endable by *any* unauthenticated caller who guesses a session ID.
- Session IDs are `session_<epoch_ms>` — **guessable** (sequential timestamps).
- Satisfies "works without Clerk", violates the spirit of "prevent users from
  accessing another user's sessions".

### Option 2 — Opaque per-session token (strongest, needs a schema change)
`POST /session/start` returns a random `session_token`; guest get/end require it.
- Needs a new column + migration → **out of Phase A scope** (the task forbids schema work).

### Option 3 — Unguessable session ID for guests, shared identity (recommended)
Keep the shared `"guest"` owner, but make guest session IDs **cryptographically
unguessable** instead of `session_<epoch_ms>` (e.g. `session_<uuid4hex>`). Capability
then comes from possession of an unguessable ID, not from a client-asserted user_id.
- No schema change, no migration, no new dependency (`uuid` is stdlib).
- Ownership check: `session.user_id == effective_user_id`, where
  `effective_user_id = current_user["sub"] if current_user else "guest"`.
- Authenticated behaviour unchanged.
- Cost: session IDs change format. Any consumer parsing the `session_<ms>` pattern
  would break — needs confirmation that nothing does.

### Option 4 — Development-only bypass, authenticated ownership strict
Ownership is enforced strictly **when Clerk is configured**. When it is not
configured, treat the API as a trusted local/development instance: allow
get/end for any session ID and document the bypass loudly.
- Honest about the fact that an unauthenticated API has no identity at all.
- Preserves strict ownership in the only configuration where identity exists.
- Risk: if this ships to production with Clerk unset, it is wide open.

---

## 4. Recommendation

**Option 3**, with the ownership rule table below:

| Clerk configured | Caller | Can read/end `user_id="guest"` session | Can read/end `user_id="<clerk-sub>"` session |
|---|---|---|---|
| No  | anonymous        | yes | no |
| Yes | authenticated A  | no  | only A's own |
| Yes | authenticated B  | no  | only B's own |
| Any | anonymous        | —   | → 401 |

Status codes: missing session → 404, ownership mismatch → 403 (unchanged from current code).

Additionally, `GET /session/user/{user_id}` becomes: unauthenticated callers may
only request `user_id="guest"` and get back guest sessions **only** (never another
user's); authenticated callers only their own.

---

## 5. What is needed from you

Please confirm, and I will implement:

1. **Which option** (I recommend 3).
2. **Whether changing guest session IDs** from `session_<epoch_ms>` to unguessable
   IDs is acceptable (checking: does the popup, dashboard, or any test parse the
   `session_<milliseconds>` format?).
3. **Do not-delete constraint:** `session_1793801022820` must survive — if IDs change
   format, this existing row keeps its old ID and must still be retrievable.

If you prefer to keep the existing ID format and accept the weaker guarantee,
**Option 1** is a two-line change and can be done immediately — but I did not do it
because it fails the ownership requirement as written.
