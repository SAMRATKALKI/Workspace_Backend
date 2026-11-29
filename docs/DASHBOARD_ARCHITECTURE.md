# WorkSpace — Dashboard Backend Integration Architecture (Phase 0 Audit)

**Status:** Phase 0 repository audit complete. **No code has been modified.** This document records *verified* API contracts, data flow, session/timetable lifecycle, historical data availability, missing capabilities, and concrete implementation requirements for the three dashboard features. It is grounded in read-only inspection of source code, schemas, services, migrations, repository docs (`docs/CODEBASE_ARCHITECTURE.md`, `docs/API_CONTRACTS.md`), and **read-only** PostgreSQL inspection of `workspace_test`. **Implementation does not begin until this audit is approved.**

> **Note on screenshots:** The referenced design screenshots were not attached to my session and my current model has no image input. Findings below are derived from the *actual code*, the existing component structure, and your textual specification. The second screenshot's intent is already substantially realized in `SessionTimer.js` + `CurrentSession.js` (dark card, blue circular progress ring `rgba(59,130,246,1)`, `HH:MM:SS`, `REMAINING`, session info below). Confirm visual deltas (e.g. the hardcoded `13:56` bell chip, `Complete ✓` copy) at approval.

---

## 0. Scope, targets, and hard constraints

### 0.1 Repository topology (verified)
- **Task repository:** `D:\Workspace backend\Workspace-new` (git repo; **not** the working directory root `D:\Workspace backend`).
- **Canonical architecture doc (mandatory, read):** `D:\Workspace backend\Workspace-new\docs\CODEBASE_ARCHITECTURE.md`.
- **FastAPI + PostgreSQL + Clerk backend (ACTIVE, system of record):** `D:\Workspace backend\Workspace-new\ai-backend`, app `app.main:app`, served `http://localhost:8000`. PostgreSQL 15.4. SQLAlchemy **async** + asyncpg. Alembic head `a1b2c3d4e5f6`. **`workspace_test`** database present (`SELECT current_database();` → `workspace_test`).
- **Dashboard frontend (TARGET):** `D:\Workspace backend\Workspace-new\Workspace frontend`, **Vanilla JS ES Modules**, no framework, served on `http://localhost:3000` by `local_server.py`, app root `client/`, dashboard `client/modules/dashboard/pages/dashboard.html`, controller `client/modules/dashboard/index.js`. It is a **nested git repo** (currently clean); `docs/API_CONTRACTS.md` (`Workspace-new`) explicitly says **"Do not integrate temporary `frontend/`; target `Workspace frontend/` only."**
- **NOT targets / NOT to be touched:**
  - `Workspace-new/frontend/` — *temporary* vanilla-JS dashboard, `NOT WIRED`, mock fallbacks; `docs/API_CONTRACTS.md` says do not integrate.
  - `Workspace-new/app/` — standalone **CV biometric** FastAPI service (`app.main:app`, Mongo, `STANDBY / NOT WIRED`).
  - `Workspace-new/backend/` — Node **voice assistant** prototype on `:4001`, `STANDBY`.
  - `ai-backend` **separate `app/`** vs `Workspace-new/app` — disambiguate.
- **Chrome extension `Workspace-new/browser-extension` (Manifest V3):** **NEVER modify Layer 1 or Layer 2.** It is *read* here only. Relevant facts (Feature 1/“break”): it is the **session producer** (`POST /session/start`, `PUT /session/{id}/end`, `POST /analyze/*`, timetable reads `GET /study-plans/timetable`); it has its own local break state `workspaceBreakState` (`breakActive`, `breakStartMs`, `breakDurationMs`, `breakDeadlineMs`, `getBreakState()`, `ws-break-end`, `workspaceBreakEnforcement`) **exposed via Chrome messaging, not the backend**; there is **existing uncommitted work** in `browser-extension` (`background_simple.js`, `popup_simple.js`, `tests/lifecycle/session_break*`, `session_completion`, etc.). **Read-only.**

### 0.2 Hard engineering rules (from task + verified repo conventions)
- Preserve **Vanilla JS + FastAPI + PostgreSQL + Clerk**. **No new frameworks / no unnecessary infrastructure.** No WebSockets/SSE (none exist; polling/sync only).
- **No duplicate session logic, no duplicate timer state.** The countdown is a *pure read-model* of backend-persisted timestamps; **the backend is the single timer authority.** Do not rewrite the session lifecycle. Reuse existing services/repositories/endpoints.
- **No fabricated analytics / no dummy data.** Replace mocks with real PostgreSQL data; zero-fill *missing days* with `0`, never invent durations.
- **Identity from verified Clerk token only.** Never trust client-supplied `user_id`. Scope every query to `claims.sub`. (FastAPI `get_current_user` / `resolve_session_caller`.)
- **Preserve existing uncommitted and untracked changes.** Do not revert/overwrite. **No destructive Git.** No commits.
- **Do not touch** `docs/CODEBASE_ARCHITECTURE.md`-described standalone `app/`, voice `backend/`, temp `frontend/`, Chrome extension.
- **Database testing:** use **`workspace_test`**. **Before testing or modifying any DB records, verify `SELECT current_database();` returns `workspace_test`.** DB-backed tests set `WORKSPACE_TEST_DATABASE_URL` (default falls back to `DATABASE_URL`) + `WORKSPACE_TEST_DB_NAME=workspace_test`, with a **fail-closed DB-name guard**; suite run as `python -m pytest -q tests`. **Never** point tests at `Workspace`. No destructive ops. Do not modify records in Phase 0.

---

## 1. Verified current state of the dashboard

### 1.1 Frontend (`Workspace frontend/client/modules/dashboard`)
- **Bootstrap** `index.js`: `initNavbar()` → `authService.waitForAuthReady()` → require `authState.isLoggedIn()` (else redirect `index.html`) → `dashboardService.load()` → `render()`. `render()` destroys `destroyFocusMonitoring()` + `destroySessionTimer()`, rebuilds mounts `#dbConsistencyMount`, `#dbMonitoringMount`, `#dbGrowthMount`, `#dbTimerMount`, `#dbSessionMount`, `#dbStudyMount`. Loading/error states `_renderLoading` / `_renderError` (+ Retry). `dashboardState` is a **singleton** with deep-copied `getState()`.
- **Mounted components (relevant):** `renderConsistencyHeatmap` (`ConsistencyHeatmap.js`, **365-day** grid), `renderSessionTimer`, `renderCurrentSession`, `renderStudyProgress`. (`ConsistencyTracker`/`ContributionHeatmap` 90-day variant exists but is **not** mounted in `index.js`.)
- **`dashboardService.load()`** (already **partially** wired, verified):
  - `GET /session/focus/current` `mode:'authenticated'` → `focus`
  - `GET /session/user/{clerkUserId}` `mode:'authenticated'` → `sessions` (`data.sessions`), `clerkUserId = authState.getUser()?.id`
  - `GET /study-plans/timetable` `mode:'authenticated'` → `data.study_blocks` / `next_study_block`
  - `Promise.allSettled` for the three; mock for `consistency`/`growth`/`monitoring`.
- **What is currently REAL vs MOCK (verified):**
  - `currentSession` + `timer`: derived from `/session/focus/current` + `/session/user/{id}` + `/study-plans/timetable`.
  - `studyStats` + `sessionList`: derived from `/session/user/{id}` (`status==='completed'`, `start_time`/`end_time`, `goal_minutes`, `timetable_entry_id`).
  - **`consistency` (heatmap): `mockGetConsistency()` — MOCK** (365 synthetic days, `DAILY_TARGET=6h`, random; `_levelFromHours` target=6).
  - `growth`: `mockGetGrowth()` — MOCK. `monitoring`: `mockGetMonitoringStatus()` — MOCK. (**Out of scope** for this task.)
- **`SessionTimer.js` (current behavior; Feature 1 target component):**
  - dark `db-section db-timer`, title `SESSION TIMER`, expand icon, SVG ring `RADIUS=80`, `CIRCUMFERENCE≈502.65`, `stroke-dasharray`, `stroke-dashoffset`, `rotate(-90 100 100)`, track `.db-timer-track`, progress `.db-timer-progress` **`stroke: rgba(59,130,246,1)`**, `transition: stroke-dashoffset 1s linear`.
  - **`HH:MM:SS`** `_formatTime`, sub-label `REMAINING`/`FINISHED`, `Complete ✓`, `isRunning`.
  - **Countdown mechanics (current):** `setInterval(...,1000)` calls **`dashboardService.tickTimer()`** which **decrements `dashboardState.timer.remainingSeconds` locally** (`dashboardState.tickTimer()`); ratio = `remaining/total`. **No per-second API.** Stop at `0`.
  - **PROBLEMS vs requirements (verified):** `remainingSeconds = target_minutes*60 - elapsed_minutes*60` from **server-truncated `elapsed_minutes`**, not `deadline - now`; **no periodic re-sync**; **no `visibilitychange`/focus resync**; **no completion/break/idle/loading/error states**; **hardcoded `13:56` bell chip**; timer total not recomputed; **frontend becomes a second timer authority** (local decrement); `setTimerRunning` exists but unused by backend.
- **`CurrentSession.js` (Feature 2 target component):**
  - `db-section db-session`, `NOW STUDYING`, subject, topic, `GOAL`, `ENDS`, HTML-escaped.
  - Empty → `<div class="db-session-empty">No active session</div>`. (Already satisfies `No active session`; must **clear stale** state.)
  - **PROBLEMS vs requirements (verified):** `topic` set to `activeBlock.subject` (duplicate, not real topic); `endTime` = **`activeBlock.scheduled_end` (scheduled timetable end)** ← **requirement says use actual session end, NOT scheduled timetable end**; `goal` = `~${targetMinutes} minutes`; `endTime` `formatTtTime(scheduled_end)`; `startTime=focus.session_start`.
- **ConsistencyHeatmap (Feature 3 target component):**
  - `ConsistencyHeatmap.js` title `Consistency Over Time`; `renderHeatmapGrid`; **365-day**, `CELL_SIZE=10`, `GAP=3`, `ROWS=7`, **Monday-first** padding, month labels `renderMonthLabels`, weekday labels `renderWeekLabels` (`Mon/Wed/Fri`), **`renderHeatmapLegend` `Less→More`** levels `ch-level-0..4`, tooltip `HeatmapTooltip`, `ch-grid-wrapper` SVG `viewBox`. Dark theme `consistencyHeatmap.css`. **`ConsistencyData.heatmap`**.
  - Cell levels `0..4`. **Currently fed by `mockGetConsistency()`.**
  - Contract `HeatmapDay { date, studyHours, targetHours, completionLevel }`. `ConsistencyTracker` additionally uses `todayHours`, `streakDays`, `dailyTarget` (only relevant if `ConsistencyTracker` is used; **not** required by `ConsistencyHeatmap`).
- **State `dashboardState`:** `consistency, growth, monitoring, currentSession, timer, studyStats, sessionList, isLoading, error`; `setTimer`, `setCurrentSession`, `tickTimer`, `setTimerRunning`, `setConsistency`, etc.
- **Contracts `DashboardContracts.js`:** `HeatmapDay`, `ConsistencyData`, `CurrentSession`, `TimerState`, `GrowthData`, `MonitoringStatus`, `DashboardState`. `CurrentSession.endTime` documented "Display string e.g. 10:30 AM"; `startTime`. **No `deadline`, no `session_end`, no `status`** on `CurrentSession`; `TimerState` has no explicit `status`/`state`.
- **Styles:** dark theme `shared/styles/variables.css`; `.db-timer-*`, `.ch-*`. `renderHeatmapGrid` responsive `viewBox`; legend; **need responsive check** at implementation (not blocking audit).

### 1.2 Existing API client & auth (verified)
- **`shared/api/httpClient.js`:** `request({path,method,mode,query,body,headers,timeoutMs,signal})`; `mode: 'public'|'authenticated'|'guest'`; `resolveApiBaseUrl()` (runtime config `apiBaseUrl`, else **`http://localhost:8000` on localhost**); `Authorization: Bearer <token>`; **10s timeout**; normalized `ApiError {status,category,details}`; no auto-retry on mutations; `parseResponse` handles `204`, JSON, empty, non-JSON. **`mode:'authenticated'` → `getAccessToken()`.**
- **`modules/authentication/services/tokenProvider.js`:** `getAccessToken()` → `clerk.session.getToken()`; discriminated `{status:'token'|'none'|'initializing'|'unavailable'|'error'}`; **never persists JWTs.**
- **`clerkClient.js`:** loads `@clerk/clerk-js@6` + `@clerk/ui@1` from Clerk Frontend API domain derived from publishable key; `window.__WS_RUNTIME_CONFIG__.clerkPublishableKey`.
- **`authService.js`:** `waitForAuthReady()`, Clerk `clerk.isSignedIn` + `clerk.user`; `setAuthenticatedFromClerkUser`.
- **`authState.js`:** `user = {id: clerkUser.id, name, email, photo}`; `isLoggedIn()`; `getUser()`. **`user.id` = Clerk `sub`.**
- **Config:** `local_server.py` serves `runtime-config.js`, injects `clerkPublishableKey` (`CLERK_PUBLISHABLE_KEY`) + `apiBaseUrl` (`API_BASE_URL`, else fallback `http://localhost:8000`); `Workspace frontend/.env.local`. `http://localhost:3000` is in backend `allowed_origins`. **Clerk configured on backend** (`CLERK_JWKS_URL`, `CLERK_JWT_ISSUER`; `CLERK_JWT_AUDIENCE` optional/unset). **Clerk-unconfigured local mode** = guest (`resolve_session_caller` `(None,False)`, `user_id="guest"`) but `study-plans/*` uses `get_current_user` → **503** if Clerk not configured. `docs/API_CONTRACTS.md`.
- **Backend auth (`app/core/auth.py`):** `get_current_user` (**503** if Clerk not configured; **401** invalid/missing `WWW-Authenticate: Bearer`); `verify_clerk_token` `RS256`, `exp`/`nbf` verified, `iss`/`aud` if configured, **non-empty string `sub`**, JWKS cache TTL + one forced refresh; **invalid presented token never downgrades to guest.** `resolve_session_caller` (session routes): invalid token → 401; no token → `(None,True)` anonymous candidate (endpoint decides); Clerk-not-configured → `(None,False)` guest/dev. **Identity = `claims.sub`.**

---

## 2. Backend session model, lifecycle, timetable linkage (verified)

### 2.1 `sessions` table (`app/models/db/session.py`, `app/services/session_service.py`, migrations)
| Column | Type | Notes |
|---|---|---|
| `id` | VARCHAR PK | `session_<uuid4hex>` (`SessionService.generate_session_id`); legacy ids representable |
| `user_id` | VARCHAR NOT NULL, indexed | **Clerk `sub`** for authenticated; `"guest"`; **NOT a FK** to `users` |
| `subject` | VARCHAR NOT NULL | derived from timetable `cells.work.value` when `timetable_entry_id` given; `serialize_timetable_subject`; else client subject |
| `goal_minutes` | INTEGER NULL, `1..480` at API | **study goal / planned duration**; NULL allowed |
| `status` | VARCHAR NOT NULL, indexed | **only `'active'` \| `'completed'`. No `'break'`.** |
| `start_time` | TIMESTAMPTZ NOT NULL, indexed | **actual persisted session start** (`datetime.now(timezone.utc)`), serialized ISO-8601 `Z`. **THE authoritative start.** |
| `end_time` | TIMESTAMPTZ NULL | **actual session end**; **NULL while `active`**; set on completion. NOT a scheduled timetable end. |
| `average_focus`,`scores`,`timeline`,`sites` | float/ARRAY/JSONB | outcome data; `timeline`,`sites`; not needed for duration |
| `timetable_entry_id` | VARCHAR(64) NULL | **link to `daily_study_plan_entries.id`** (UUID-as-string); **not a DB FK**; NULL for generic sessions; `entry_type=='session'`, not already completed, ownership validated at start; completion marks it `completed`. |

`session_events` (`app/models/db/session_event.py`): `id BIGSERIAL`, `session_id FK→sessions.id`, `user_id`, `type`, `content_type`, `distraction_score`, `focus_score?`, `fatigue_score?`, `timestamp TIMESTAMPTZ`. **Not required for study-duration aggregation.**

### 2.2 Actual session start & deadline fields (verified) — **answer to "Actual session start and deadline fields"**
- **Actual start:** `sessions.start_time`. (Session API field `start_time`; `/session/focus/current` `session_start`.) Not `daily_study_plan_entries.start_time` (a `"HH:MM"` string) and not `scheduled_start`.
- **No `deadline` column exists.** No `end` timestamp while active. **Effective session deadline is derived** (single definition, used by backend itself in `SessionRepository.complete_expired_sessions`):
  ```
  session_end / deadline  =  sessions.start_time + COALESCE(sessions.goal_minutes, :session_default_duration_minutes) minutes
  ```
  `settings.session_default_duration_minutes = 60`. **Auto-completion** runs `complete_expired_sessions` (lazy, server-time): sets `status='completed'`, `end_time=func.now()` when `deadline + settings.session_expiry_grace_minutes <= now`, `session_expiry_grace_minutes = 15`. Idempotent (`status='active'` predicate). Called on `/session/start` and `/session/focus/current`.
  > **Countdown target = `start_time + COALESCE(goal_minutes, 60)`. Auto-complete happens at `+15min` grace.** Display target and auto-complete moment differ; surface both, never conflate with `scheduled_end`.
- **Actual end:** `sessions.end_time` once `status='completed'`; **actual completion time** (`func.now()` at completion / `datetime.now(timezone.utc)`), which can differ from planned `deadline` (manual `/end` early; `+grace` auto-complete; `end_time=func.now()`).
- **Scheduled timetable times are separate:** `daily_study_plan_entries.start_time`/`end_time` `"HH:MM"` + `daily_study_plans.plan_date`; serialized `scheduled_start`/`scheduled_end`, `duration_minutes`, `completed`, `completed_at`. **Scheduled `scheduled_end` ≠ session `end_time`. Requirement: use actual session end, NOT scheduled timetable end.**
- **Persisted-field note:** countdown authority = `start_time` + `goal_minutes` (+ `session_default_duration_minutes` fallback), all persisted. **Do not create client-side timer state as authority.**

### 2.3 Session creation/completion lifecycle (verified; **do not rewrite**; includes existing uncommitted work)
1. **Create** `POST /session/start` (`SessionStartRequest{subject, goal_minutes?(1..480), timetable_entry_id?, user_id?ignored}`):
   - `user_id` = `claims.sub` (authenticated) else `"guest"`. `timetable_entry_id` + `"guest"` → 401.
   - With `timetable_entry_id`: `_resolve_study_session_params` → `UserRepository.get_by_clerk_user_id`, `DailyStudyPlanRepository.get_entry_by_id`, **ownership** (`entry.daily_plan.user_id == internal users.id`), `entry_type=='session'`, `not entry.completed`, `entry_type`/duration; **subject + `goal_minutes` derived from timetable**, client values not trusted; `goal_minutes` must match `entry_duration_minutes` if provided. (`PERSISTENT_TIMETABLE_SENTINEL_DATE=1970-01-01`; today-UTC plan precedence in `get_timetable_for_extension`.)
   - `complete_expired_sessions`, per-user `pg_advisory_xact_lock`, **one active session per user**; existing valid active session returned for reconciliation. Insert `status='active'`, `end_time=NULL`, `start_time=now`, `scores=[]`, `timeline=[]`, `sites=[]`, `average_focus=0`. **Response `SessionStartResponse{data.session:SessionData}`.**
2. **Read active** `GET /session/focus/current` (`FocusSessionResponse`, §3.1).
3. **End** `PUT /session/{session_id}/end` (`SessionEndRequest{average_focus 0..100, scores non-empty, timeline?, sites?, session_id?ignored, user_id?ignored}`): ownership; `SessionRepository.update` `status='completed'`, `end_time=now`, metrics; **idempotent** (already completed → unchanged); **marks linked `daily_study_plan_entries` `completed=true`,`completed_at=now`** (`mark_study_block_completed`, idempotent; **existing uncommitted changes** also preserve completion across `replace_entries` + `completed_at` serialization + `test_session_completion_timetable.py`/`test_completed_entry_stability.py`). Only the linked entry is touched.
4. **Auto-complete** `complete_expired_sessions` (§2.2); `end_time=now`, no metrics; idempotent. (Browser-extension `ws-break-*` break runtime is **extension-local**, not backend; `session_*` `status` unaffected.)
5. **Events** `record_event_validated` → `session_events`; ownership; **not used for duration**.
6. **Session list** `GET /session/user/{user_id}` self-only. **By id** `GET /session/{session_id}` + `check_session_access`. **No global list; no pagination.**

### 2.4 Session ↔ timetable connection (verified) — **answer to "How session data connects to timetable entries"**
- `sessions.timetable_entry_id` (string) → `daily_study_plan_entries.id` (UUID, stored as string); **not a FK**; validated at start; `NULL` = generic session.
- `sessions.user_id` (Clerk `sub`) → `users.clerk_user_id`; **`daily_study_plans.user_id` = internal `users.id` (UUID)**; `daily_study_plan_entries.daily_plan_id` → `daily_study_plans.id`; `daily_study_plans.user_id` owner; `daily_study_plans.plan_date` + `PERSISTENT_TIMETABLE_SENTINEL_DATE`.
- `sessions.subject` ← `StudyPlanService.serialize_timetable_subject(entry)` (`cells.work.value`, fallback any string cell) at start; **`GET /study-plans/timetable`** returns `study_blocks[]{id,subject,scheduled_start,scheduled_end,duration_minutes,completed,completed_at,break_after_id}`, `breaks[]`, `next_study_block`, `has_timetable`,`has_plan`. **`GET /study-plans/daily?date=`** returns full `daily_plan` incl `cells`, **404 if none**. **Match active session to its timetable entry by `timetable_entry_id == study_blocks[].id`.**
- **`entry_type`:** `'session'` (study block) \| `'break'`. `cells` JSONB `{ [columnKey]: {value,...} }`; `work` = subject. **`serialize_daily_plan` does not include `completed`/`completed_at`**; `_serialize_timetable_block` (extension) does. **No persisted `topic`/`description`/`goal` on `sessions`.**
- **Timetable ownership** uses **internal `users.id`**, distinct from session `user_id`. `UserService.get_or_create_internal_user(clerk_sub)`.

---

## 3. Verified API contracts (existing) — **answer to "Existing active-session endpoint and response schema"**

### 3.1 `GET /session/focus/current` — **THE active-session endpoint** (`app/api/routes/session.py`)
- **Auth:** `resolve_session_caller`. Clerk configured + no/invalid token → **401** (invalid token always 401); **no anonymous** when Clerk configured; Clerk not configured → `user_id="guest"`. `user_id` = `claims.sub`. (There is **no** `GET /session/active`.)
- **Side effect:** `complete_expired_sessions` + commit (lazy expiry) → returns latest `status='active'` `ORDER BY start_time DESC` for this user only. **Per-user isolation.**
- **200 `FocusSessionResponse` (`app/models/responses.py`):**
```json
{
  "success": true, "timestamp": "<ISO>",
  "session_active": true,
  "session_id": "session_<hex>",
  "subject": "Physics",
  "timetable_entry_id": "uuid-string|null",
  "duration_minutes": 45,             // sessions.goal_minutes (nullable; NOT defaulted)
  "session_start": "2026-11-26T12:00:00Z",   // persisted sessions.start_time ISO-8601 Z
  "elapsed_minutes": 3,               // int TRUNCATED; recomputed at request time; see caveats
  "target_minutes": 45,               // sessions.goal_minutes OR 120  ← NOTE fallback 120
  "distractions_blocked": 0,          // hardcoded 0
  "productivity_score": 0.0           // sessions.average_focus
}
```
- **Inactive payload:** `{success:true, session_active:false, session_start:null, elapsed_minutes:0, target_minutes:120, distractions_blocked:0, productivity_score:0.0}` (`session_id`/`subject`/`timetable_entry_id`/`duration_minutes` absent→null).
- **⚠ Verified gaps (Feature 1):**
  - **No `end_time`, no `session_end`, no `deadline`, no `planned_end`, no `scheduled_end`.** Effective deadline must be derived from `session_start` + `target_minutes`; **no authoritative backend-computed deadline is returned.**
  - **`target_minutes` fallback `120`, but backend auto-completion uses `COALESCE(goal_minutes, session_default_duration_minutes=60)`.** When `goal_minutes` is NULL, displayed target ≠ real auto-complete point. **`duration_minutes` = raw `goal_minutes` (nullable); `target_minutes` = `goal_minutes or 120`.**
  - **`elapsed_minutes` = `int(elapsed)` truncated; recomputed server-side at request time; uses `datetime.utcnow()` (naive) vs `start_time` parsed naive-UTC (`Z`/`+00:00` stripped, no tz offset normalization); `0` on parse error.** Not authoritative for a per-second countdown. **Use `session_start` + `target_minutes`, compute remaining client-side, resync.**
  - No `status` field (only `session_active`); no `end_time`; no `break`; `subject` may be `null`.
- Current `dashboardService` uses only `session_active`, `target_minutes`, `elapsed_minutes`, `session_start`, `timetable_entry_id`, `session_id`, `subject`, `average_focus`. **Currently computes `remainingSeconds` then `tickTimer()` local decrement — Feature 1 must replace with `deadline - now`.**

### 3.2 `GET /session/user/{user_id}` — session history
- **Auth:** Clerk required; `claims.sub == user_id` else **403**; guest enumeration denied (**401** Clerk-configured / **403** otherwise). `user_id` = Clerk `sub`.
- **200 `UserSessionsResponse{data.sessions: SessionData[]}`** `ORDER BY start_time DESC`. **Unbounded; no pagination/date filter.**
- **`SessionData`:** `id,user_id,subject,goal_minutes,status,start_time,end_time,average_focus,scores,timeline,sites,timetable_entry_id`. **`end_time` present (NULL if active).** ISO-8601 `Z`. `start_time` non-null. **`goal_minutes` nullable.**
- **Historical duration data available:** `end_time - start_time` for `status='completed'` + `end_time IS NOT NULL`. (See §4.)

### 3.3 `GET /session/{session_id}` / `PUT /session/{session_id}/end`
- `GET` **200 `SessionGetResponse{data.session:SessionData}`**; **404**; ownership `check_session_access` (`claims.sub` match / guest-by-id / **403**; **401** if needed). Guest bearer-id. (Useful to get `end_time`/`goal_minutes` for a specific session.)
- `PUT .../end` **`SessionEndResponse{data.session:SessionData}`** completed. (Not used by dashboard; lifecycle owned by extension/session engine.)

### 3.4 Study plans / timetable (authenticated `get_current_user`, internal user; `/study-plans`)
- `GET /study-plans/timetable` → `{success:true,data:{has_timetable,has_plan,study_blocks[],breaks[],next_study_block}}` (today-UTC plan, else `1970-01-01`, else empty; `study_blocks[].scheduled_start/end` `"HH:MM"`, `duration_minutes`, `completed`, `completed_at`, `break_after_id`; `subject=cells.work.value`). **Already used.**
- `GET /study-plans/daily?date=YYYY-MM-DD` → `{data.daily_plan}` (`entries[].cells`, `start_time`,`end_time`,`entry_type`,`position`,`completed`,`completed_at`,`columns_snapshot`,`plan_date`); **404 if no plan.**
- `POST /study-plans/daily`, `PATCH /study-plans/daily/{id}`, templates CRUD (`/study-plans/templates*`). **Not needed for read-only dashboard.**
- `GET /study-plans/timetable` requires Clerk **503** if Clerk not configured. (Stage-1 doc `docs/API_CONTRACTS.md`.)

### 3.5 Profile / study goal (authenticated)
- `GET /profile/me` → `profile.serialize_profile(...)` incl `targetStudyHours`, `target_minutes`/`target_daily_minutes` source = **`study_goals.target_daily_minutes`**; `preferredStudyTime`, etc. `GET /profile/status`, `PUT /profile/me`, `POST /profile/sync-local`. **`study_goals`:** `target_daily_minutes>0`, one per user, **`StudyGoalRepository.get_by_user_id(internal UUID)`**. **Study goal for card = `sessions.goal_minutes` + optional `study_goals.target_daily_minutes`.** (`sessions.goal_minutes` nullable.)
- `docs/architecture/ApiContracts.md` (`Workspace frontend`) `/api/analytics/growth`, `/api/auth/google`, `/api/timetable` are **aspirational/stale; NOT implemented** in `ai-backend`. Real contracts = `Workspace-new/docs/API_CONTRACTS.md` + code.

### 3.6 BaseResponse / conventions
`{success, timestamp}` + route-specific. Session `{success,timestamp,data:{...}}`; study-plans `{success:true,data}` (no `timestamp`). 401 invalid/missing; 403 ownership; 404 not found; **422** Pydantic; 503 Clerk-not-configured; **404 for `GET /study-plans/daily` no plan.** httpClient `ApiError.category`. **No global `/analytics`.**

---

## 4. Available historical study-duration data (verified)

- **Primary source: `sessions`.** `status='completed'`, `end_time IS NOT NULL`, `start_time`, `user_id` (Clerk sub), `goal_minutes`, `subject`, `timetable_entry_id`. **Actual duration = `end_time - start_time`.** (`average_focus`/`scores`/`timeline`/`sites` are outcome data, **not** duration.) `status='active'` sessions have `end_time=NULL` and should **not** count toward historical daily duration (until completed); effective deadline can be considered for "today so far" but requirement says **actual** duration.
- **Existing duration derivation (frontend `dashboardService`):** `endMs-startMs` (`end_time-start_time`) `endMs>startMs`, **fallback `goal_minutes`**, `Math.round(/60000)`. **Existing analytics API check: NONE.** (`grep analytics` → only `intelligence_service` comment; no `/analytics` router; `docs/architecture/ApiContracts.md` `/api/analytics/growth` not implemented.) **Consistency heatmap = MOCK** (`mockGetConsistency`).
- **`GET /session/user/{id}`** returns full `SessionData[]` (then JS-aggregate) — exists, but **no PostgreSQL-side daily aggregation, no date range, no zero-fill, no timezone handling, unbounded.** Requirement prefers narrowly scoped PostgreSQL aggregation (§5).
- **Timetable completion `completed`/`completed_at`** exists but **≠ study duration**; **do not** use for duration. `study_goals.target_daily_minutes` = **daily target**, not actual.
- **`session_events`** has `timestamp`s but no duration; not needed. **`url_cache`, `devices`, `pairing_codes`, etc. irrelevant.**
- **Timezone:** `start_time`/`end_time` **TIMESTAMPTZ UTC**; `daily_study_plans.plan_date` local `DATE`; timetable `"HH:MM"` local; `complete_expired_sessions` uses PostgreSQL `now()`. **No user timezone stored.** Frontend uses local `new Date()` (`HeatmapGrid`, mock `_isoDate`). **Calendar-day bucketing timezone must be defined** (§5, §7).
- **`workspace_test` (read-only check):** `sessions` 95 (`active` 7, `completed` 88); `session_events` 0; `users` 863; `daily_study_plans`/`daily_study_plan_entries`/`study_goals` 0; `sessions` columns as §2.1. (Test fixtures, not production.) Confirms **`end_time - start_time`** data exists; **`daily_study_plans`** schema present. Schema verified `information_schema`. PostgreSQL 15.4. `workspace_test` `current_database()` = `workspace_test`. **No records modified.**

---

## 5. Missing APIs / capabilities (gap analysis) — **answer to "Missing APIs, if any"**

1. **No daily study-duration analytics endpoint.** No `/analytics`, no PostgreSQL daily aggregation, no zero-fill, no `from/to`, no `tz`, no `target`. Consistency heatmap uses **mock**. (`GET /session/user/{id}` + JS partially compensates.) **→ Feature 3 requires a new narrowly scoped authenticated endpoint** (proposal §5.1). *This is the only required new API; everything else reuses existing endpoints.*
2. **`/session/focus/current` does not return actual `end_time`/`session_end`/`deadline`.** Only `session_start`,`target_minutes`,`duration_minutes`,`elapsed_minutes`. **→ Either derive `deadline = session_start + COALESCE(target_minutes,60)` (persisted fields, no new API) OR add an additive `session_end`/`deadline` + `end_time` to `FocusSessionResponse`** to make backend authoritative. **"Frontend must not become a second timer authority"** favors exposing authoritative `session_end`. *Decide at approval; derivation is sufficient if `target_minutes` is corrected (next item).*
3. **`target_minutes` fallback `120` ≠ backend auto-completion `COALESCE(goal_minutes, session_default_duration_minutes=60)`.** When `goal_minutes` NULL, countdown target ≠ real end. **→ align fallback / expose `session_default_duration_minutes`.**
4. **`elapsed_minutes` truncated + naive-UTC recomputed; not authoritative.** **→ countdown uses persisted `session_start`+`target_minutes`, client clock rendering only, periodic resync.**
5. **No backend `'break'` session status.** `status ∈ {active, completed}`. Breaks = **timetable `entry_type='break'`** + **extension-local `workspaceBreakState`** (not exposed via `/session/*`; dashboard can't read Chrome storage). **→ countdown `break` state must be derived (no active session + scheduled/extension break) or remain a documented no-op; no fabricated break.** Requirement says *handle* break, not invent it. *See §7.4.*
6. **No persisted session `topic`/`description`.** `sessions.subject` only; **topic/description from timetable `cells`** (`GET /study-plans/timetable` / `daily`), which are optional. **Current `CurrentSession.topic` is set to `subject`.** **→ "Topic or description" only when present; don't fabricate.**
7. **`end_time` NULL while active; no authoritative `scheduled_end` linkage to session.** **Actual end time** = `end_time` (completed) / derived `start_time+goal_minutes` (active); **NOT `scheduled_end`.** Current `CurrentSession.endTime` uses `scheduled_end` ← **must change (Feature 2).**
8. **No real-time push.** No WebSockets/SSE. **→ reasonable synchronization = periodic re-fetch `/session/focus/current` + `visibilitychange`/`focus` + on-countdown-zero re-sync + rely on backend `complete_expired_sessions`; never poll per second.** *Per requirement, do not add WS infra.*
9. **`GET /session/user/{id}` unbounded; `GET /study-plans/daily` 404.** **→ new analytics endpoint returns bounded range; handle 404 timetable.**
10. **Clerk-unconfigured mode inconsistency:** session routes → guest `"guest"`; **study-plans → 503**; `get_current_user` → **503**. **Dashboard requires Clerk** (`waitForAuthReady` + `isLoggedIn`); **new analytics endpoint should use `get_current_user` (fail-closed 503/401).** Not rely on guest. `docs/API_CONTRACTS.md`.
11. **`ConsistencyData` currently mock-shaped** + `ConsistencyTracker` expects extra `streakDays/todayHours/dailyTarget`. **→ real endpoint feeds `heatmap`; derive extras deterministically or leave ConsistencyTracker unmounted.** Not required by `ConsistencyHeatmap` (needs only `heatmap`).

### 5.1 Proposed contract — new narrowly scoped endpoint (for approval; **not implemented in Phase 0**)
```
GET /session/analytics/daily-study-time      (name TBD at approval)
Auth: get_current_user (Clerk; 401 invalid/missing; 503 Clerk-not-configured)
Identity: user_id = claims.sub  (NEVER client-supplied; cross-user => cannot occur; no admin/all-users mode)
Query:
  from=YYYY-MM-DD   (inclusive; default to -11 months to cover 12 months / 365 days)
  to=YYYY-MM-DD     (inclusive; default today)
  tz=<IANA tz>      (default "UTC"; calendar-day boundary; PostgreSQL AT TIME ZONE)
Response 200:
{ "success": true, "data": {
    "timezone": "UTC",
    "from": "YYYY-MM-DD", "to": "YYYY-MM-DD",
    "days": [ { "date": "YYYY-MM-DD", "duration_minutes": 0, "duration_seconds": 0, "sessions_count": 0 }, ... ],
    "daily_target_minutes": <int|null>   // study_goals.target_daily_minutes when present (optional)
}}
- days: CONTIGUOUS daily series; MISSING days => zero; sorted ascending.
- Aggregate in PostgreSQL:
    SELECT ... FROM sessions
    WHERE user_id = :clerk_sub AND status='completed' AND end_time IS NOT NULL
      AND <day(start in tz) or split interval> BETWEEN :from AND :to
    SUM(end_time - start_time) ...
  generate_series(:from,:to,'1 day') LEFT JOIN ... to zero-fill.
- Duration clamp GREATEST(end_time - start_time, interval '0').
- Count only user's own sessions (user isolation). No client user_id. No fabricated data.
```
**Calendar-day semantics (must confirm at approval):** *Recommended* attribute each session's duration to **calendar day(s) in `tz`**. Two options: **(a)** attribute whole duration to **day of `start_time`** in `tz`; **(b)** **split duration across midnight** in `tz`. Requirement says "actual study duration per calendar day" + **timezone boundaries** testing. *Recommend (b) splitting* for correctness; *minimum* acceptable (a). Existing dashboard uses (a). State choice explicitly. `tz` default UTC vs user-local (frontend passes `Intl...timeZone`). 

### 5.2 Intensity thresholds — **deterministic, data-driven (not arbitrary)**
- `completionLevel` 0–4 (existing `ch-level-0..4`, Less→More). **Level 0 = `duration_minutes == 0`.**
- **Derive thresholds from actual data, not magic numbers.** *Recommendation (pick one at approval; document):*
  - **Target-based (if `daily_target_minutes` known):** `0`→0; `>0 & <0.25·T`→1; `[0.25·T,0.5·T)`→2; `[0.5·T,T)`→3; `>=T`→4; OR keep existing documented `<50% / 50%–target / target / exceeded` with **real `T = study_goals.target_daily_minutes`** instead of hardcoded `6h`.
  - **Data-driven (no target):** compute thresholds from the user's **nonzero days' actual `duration_minutes` distribution** (e.g. **quartiles** `q1,q2,q3` of nonzero days; level = which quartile; deterministic given input; level 4 = `>q3`; no arbitrary constants). 
  - Hybrid: use target if `study_goals` present else quartiles.
- **No randomness; same input ⇒ same output.** Keep raw `duration_minutes` in payload so UI can re-derive; `studyHours` = `duration_minutes/60`. **No fabricated data.** Missing days `0`→level 0.

---

## 6. Frontend integration design (no code in Phase 0)

### 6.1 Reuse & minimal-change
- Keep `httpClient.request(mode:'authenticated')`, `getAccessToken`, `authState`, `waitForAuthReady`. **No second client, no second timer state.**
- **Feature 1:** `dashboardService` exposes one `loadActiveSession()` → `GET /session/focus/current`. Component derives a **read-model**; `dashboardState.timer` stores **only** `{deadlineMs, startMs, totalSeconds, sessionId, status}` — **not** a self-decrementing `remainingSeconds` source of truth. A **single** `setInterval(1000)` re-computes `remaining = deadlineMs - Date.now()` each tick (no API per second). **Replace `dashboardState.tickTimer()` local-decrement** with **resync-driven** updates. Keep `destroySessionTimer()`. No duplicate timers.
- **Feature 2:** `renderCurrentSession`; feed from `/session/focus/current` + matched `study_blocks[]` (`timetable_entry_id`) + optional `GET /study-plans/daily`. `endTime` ← **actual session end (`end_time`/derived `start_time+goal_minutes`), NOT `scheduled_end`.** `topic` ← timetable `cells` when present. `goal` ← `goal_minutes` + optional `target_daily_minutes`. **`setCurrentSession(null)` + `setTimer` idle when `!session_active`.** Keep `No active session` + clear stale. HTML-escape.
- **Feature 3:** replace `mockGetConsistency()` with real service `GET .../daily-study-time`. Feed `ConsistencyData.heatmap`; keep `renderConsistencyHeatmap`, `ch-level-*`, month/weekday labels, `Less/More`, tooltip, dark. **12 months (365 days).** Compute `completionLevel` per §5.2. **No mock.** Handle empty/loading/error. Keep responsive `viewBox`/wrapper; verify at impl. (Leave `growth`/`monitoring` mocks untouched — out of scope.)
- **Contracts:** extend `CurrentSession` with `status`,`endTime`,`sessionEnd`,`deadline`,`goal`,`topic`,`subject`,`scheduledEnd`,`timetableEntryId`,`sessionId`; `TimerState` with `status`,`deadlineMs`,`startMs`,`totalSeconds`,`sessionId`. **Keep backward-compatible.**

### 6.2 Session synchronization (Feature 1) — single authority
- **`deadlineMs`** from persisted `start_time` + `COALESCE(target_minutes,60)` (or backend `session_end` if added). **Server time sync:** capture `serverNow` at fetch; `offset = serverNow - Date.now()`; compute `remaining` against `Date.now()+offset`. **Recompute from persisted fields each resync; never accumulate local `remaining--`.** **Accuracy after refresh:** re-fetch `/session/focus/current` on mount + recompute; no client persistence of timer. 
- **1s tick for rendering only.** **API NOT every second.**
- **Resync triggers:** mount; interval **`SYNC_MS` (e.g. 10–15s, separate from 1s tick; not per-second)**; **`document.visibilitychange`→visible**; **`window focus`**; **on `remaining<=0`** (verify completion; `complete_expired_sessions` will have run; reflect `session_active=false`); **after `online`**; **`onTick` no-op**. On any fetch error → `error` state, keep last known snapshot, don't fake. On `!session_active` → `idle`/`completed`, **clear stale session**. **Backend wins on conflict.** Do not create sessions or call `/end` (lifecycle owned elsewhere). **No second timer authority.**

---

## 7. Per-feature requirements

### 7.1 Feature 1 — Live Session Countdown
- **Design (2nd screenshot):** dark card `db-timer`, title `SESSION TIMER`, expand icon, **circular blue progress `rgba(59,130,246,1)`** on `.db-timer-track`, `stroke-dasharray`/`stroke-dashoffset`, `rotate(-90…)`, `transition 1s linear`, **`HH:MM:SS`**, **"REMAINING"** label. Keep/adjust. **Remove or wire hardcoded `13:56` chip** (currently literal; **not** session data — do not ship fabricated). `Complete ✓`/`FINISHED` for completed. 
- **Retrieve active session** `GET /session/focus/current` (auth). **No per-second API.**
- **Remaining** = `max(0, deadline - (Date.now()+offset))`; **`HH:MM:SS`**; clamp. 
- **Progress** = `elapsed/planned`; `elapsed=now-start`; `planned=deadline-start`; `progress=clamp(elapsed/planned,0,1)`; `stroke-dashoffset = CIRCUMFERENCE*(1-progress)`. **Actual elapsed/planned, not scheduled.** (Today it uses `remaining/total`.) 
- **Actual session deadline** `start_time + COALESCE(goal_minutes,60)` (or `session_end`); **NOT `scheduled_end`.** 
- **States:** `loading` (initial; no data; no stale), `active` (counting; remaining>0), `completed` (remaining<=0 / `!session_active` after active; reconcile; show completed; **no fake countdown**), `break` (§7.4), `idle` (`!session_active`, never active, no break; `No active session`, remaining `00:00:00`, progress 0, not running), `error` (fetch/auth/network; `ApiError`; retain last snapshot; retry; **no fabricated numbers**). 
- **Sync** §6.2. **`session_active`** is backend truth. 
- **Preserve** `No active session`, clear stale, no dummy data.

### 7.2 Feature 2 — Current Session Information
Card **below timer** (`#dbSessionMount`, `renderCurrentSession`, `db-session`). Display:
- **Subject / work name** `sessions.subject` (= timetable `cells.work.value`) + matched `study_blocks[].subject`.
- **Topic or description** timetable `cells` (`GET /study-plans/timetable` / `daily`; `cells.work.value` + any additional `cells`, `columns_snapshot`); **no persisted session topic; omit if absent; don't fabricate; don't just repeat subject.**
- **Study goal, if available** `sessions.goal_minutes` (+ optional `study_goals.target_daily_minutes` / `GET /profile/me` `targetStudyHours`; timetable `duration_minutes`); omit if none.
- **Actual session end time** `sessions.end_time` (completed) / **derived `start_time + goal_minutes`** (active); **NOT `scheduled_end`.** Show actual time (and/or remaining from Feature 1). **Actual vs scheduled distinction.** 
- **Source** active session `/session/focus/current` (+ `GET /session/{id}` / `GET /session/user/{id}` for `end_time`) **+ associated timetable entry** `timetable_entry_id` ↔ `study_blocks[].id`. 
- **No active session** → **`No active session`**, **clear stale** (`setCurrentSession(null)`, clear timer/endTime/topic/goal), on `!session_active`, on `session_id` change, on error→idle. 

### 7.3 Feature 3 — Study Consistency Heatmap
- **GitHub-style, dark, green intensity.** `renderConsistencyHeatmap`. **`ch-level-0..4`.** **Month labels + weekday labels (Mon/Wed/Fri).** **`Less→More` legend.** Tooltip. **Responsive.** **12 months / 365 days preferred.** 
- **Metric: actual study duration per calendar day** (`end_time-start_time` completed sessions; **not** `goal_minutes`, **not** `completed_at`, **not** scheduled). **Missing days `0`.** Daily dates + aggregated durations. 
- **Check existing analytics first** (done; none). **Create narrowly scoped authenticated PostgreSQL endpoint** (§5.1). **Clerk `claims.sub`; user data isolation; no client user_id; no fabricated analytics.** 
- **Deterministic intensity thresholds based on actual data** (§5.2; not arbitrary). 
- **Calendar-day timezone** (§5.1; confirm). 

### 7.4 Feature 1 "break" state — honest mapping (no invented backend)
- Backend `sessions.status` has **no `break`.** Breaks are **timetable `entry_type='break'`** (`/study-plans/timetable` `breaks[]`, `study_blocks[].break_after_id`, `daily_plan.entries[]`) and **extension-local break runtime** (`workspaceBreakState`, `getBreakState`, `ws-break-*`; Chrome message `get_status`; **not** `/session/*`, **not** modifiable). 
- **Requirement says handle `break`.** *Options for approval:* (a) **derived break:** `!session_active` + (scheduled break block now / extension `breakActive` if available) → `break` state, countdown to `breakDeadlineMs` **only if reading extension break state** (not backend); (b) **documented `break` when no active session and next entry is a break**; (c) if no reliable source, render `idle` and **document break as unavailable** — **never fabricate break data.** **Do not modify extension.** **Do not create duplicate break timer.** 
- The dashboard currently has **no** break integration; `dashboardService` notes breaks/transitions are not sessions. 

---

## 8. Data flow (verified + proposed)

```
Clerk (browser SDK; pk_*)
  → tokenProvider.getAccessToken() → clerk.session.getToken()
  → httpClient(mode:'authenticated') Authorization: Bearer <jwt>
  → FastAPI ai-backend :8000
       get_current_user / resolve_session_caller
       → verify_clerk_token (JWKS RS256, exp/nbf, sub; CLERK_JWKS_URL; 401/503; no guest downgrade)
       → claims.sub  (session.user_id ; users.clerk_user_id → users.id for timetable/study_goals)
  → SessionService / StudyPlanService / ProfileService
  → SessionRepository / DailyStudyPlanRepository / UserRepository / StudyGoalRepository
  → PostgreSQL  (system of record)

PRODUCER (Chrome extension; NOT modified):
  /session/start  →  sessions(status='active', start_time=now, goal_minutes, subject←timetable, timetable_entry_id)
  /session/{id}/end + complete_expired_sessions → sessions(status='completed', end_time=now)
                                                   + daily_study_plan_entries.completed=true

CONSUMER (dashboard; Workspace frontend; NOT modified in Phase 0):
  Feature 1/2: GET /session/focus/current  (+ GET /session/{id} ; GET /session/user/{id})
              + GET /study-plans/timetable (+ /study-plans/daily ; /profile/me)
              [PROPOSED additive session_end]   → SessionTimer + CurrentSession (single backend authority; no 2nd timer)
  Feature 3 : GET <new>/daily-study-time   [PROPOSED]  → renderConsistencyHeatmap
              (fallback existing GET /session/user/{id} + JS, but NOT preferred per requirement)

COUNTDOWN MATH (read-model; backend persists authority):
  startMs   = Date.parse(session_start)
  total     = COALESCE(goal_minutes, session_default_duration_minutes=60) * 60   // seconds
  deadlineMs= startMs + total*1000          // or backend session_end
  remaining = max(0, deadlineMs - (Date.now()+serverOffsetMs))   // render each 1s; no per-second API
  progress  = clamp((Date.now()+serverOffsetMs - startMs)/(deadlineMs-startMs), 0, 1)
  remaining-time label "REMAINING"; HH:MM:SS; ring stroke-dashoffset=CIRCUMFERENCE*(1-progress)
  auto-complete moment = deadline + session_expiry_grace_minutes(15); reconcile via resync on remaining<=0

HEATMAP MATH (PostgreSQL; per-user; deterministic):
  duration_seconds/day = SUM(GREATEST(end_time - start_time,0)) for completed user sessions bucketed by calendar day in tz
  + generate_series(from,to,'1 day') LEFT JOIN → missing days 0
  level 0 = 0; levels 1..4 = deterministic data-driven thresholds (§5.2)
```

---

## 9. Authentication & data-isolation requirements (must verify in tests)
- Clerk **verified token required**; `sub` non-empty; invalid presented token **never** guest; invalid→**401**; Clerk-not-configured protected→**503**; `WWW-Authenticate: Bearer`. Dashboard uses `mode:'authenticated'`, `waitForAuthReady`, `isLoggedIn`. 
- **New analytics endpoint:** `get_current_user`; **`user_id = claims.sub`**; **no `user_id` query/body**; cross-user impossible; **no `"guest"`** for analytics; **no admin/all-users.** `daily_study_plans` resolved internal user but **duration aggregation on `sessions.user_id == claims.sub`.**
- Existing session routes already enforce `check_session_access`. `/session/user/{id}` `claims.sub==user_id`. `/session/focus/current` per-user. Timetable per internal user. **No secret leakage.** (`docs/API_CONTRACTS.md`.) 
- CORS `http://localhost:3000`, `Authorization` allowed; `allowed_origins` explicit.

---

## 10. Implementation order (from task; **not started**)
1. **Phase 0 audit + this doc** (current). *Stop; await approval.*
2. Active-session API integration (Feature 1 backend field `session_end`/`deadline` + `target_minutes` fallback + `goal_minutes` nullable handling **if approved**; reuse `/session/focus/current`; no lifecycle rewrite).
3. Countdown component (Feature 1).
4. Current session information card (Feature 2).
5. Historical aggregation API in PostgreSQL (§5.1) **if required** (it is; no analytics exists).
6. Heatmap integration (Feature 3; replace `mockGetConsistency`).
7. **End-to-end verification on `workspace_test`.**

---

## 11. Engineering rules & preservation checklist
- Vanilla JS ES Modules + FastAPI + PostgreSQL + Clerk; **no new frameworks/infra.**
- **Reuse existing APIs; no duplicate session logic; no duplicate timer state; backend single timer authority.**
- **No fabricated analytics/dummy data; zero-fill only missing days.**
- **Clerk identity from verified token; user isolation.**
- **Don't rewrite session lifecycle; preserve existing uncommitted/untracked changes; no destructive Git; no commits.**
- **Never modify Chrome extension Layer 1 or Layer 2; don't touch extension.** Don't touch temp `frontend/`, standalone `app/`, voice `backend/`, `Workspace-new/docs/CODEBASE_ARCHITECTURE.md`. `Workspace frontend` is nested git — keep its history intact.
- **`workspace_test`; `SELECT current_database();` = `workspace_test` before testing/modifying records; `WORKSPACE_TEST_DATABASE_URL` + `WORKSPACE_TEST_DB_NAME=workspace_test`; fail-closed; no destructive ops; don't run against `Workspace`.** (Phase 0 used read-only queries only.)

---

## 12. Testing requirements (for implementation; `workspace_test`; verify `current_database()` first)
- **Authentication:** valid Clerk → 200; missing/invalid/expired/malformed → **401**; invalid token not downgraded; Clerk-not-configured protected → **503**; cross-user → **403**; no token analytics → 401; `sub` non-empty; **user data isolation** (user A cannot see user B; no client `user_id`). Existing patterns: `tests/test_package2_clerk_auth.py`, `test_session_ownership_http_postgres.py`, `test_session_guest_contract.py`.
- **Session synchronization:** `/session/focus/current` accuracy; `session_active`; `session_start`; `target_minutes`/`goal_minutes` nullable + `session_default_duration_minutes`; **no per-second API**; **backend `complete_expired_sessions`**; resync triggers; backend-wins. 
- **Refresh accuracy:** reload → recompute `remaining`/`progress` from persisted `start_time`+`goal_minutes`; no accumulated drift; **server time offset**; `HH:MM:SS`. 
- **Completion:** `remaining<=0` → resync → `session_active=false`; `end_time`; `completed`; **not** scheduled end; **`No active session`** + **clear stale**; no fake countdown; idempotent end; auto-complete +grace. 
- **Break states:** no backend break; verify timetable `entry_type='break'` + (if used) extension `workspaceBreakState`; `break` vs `idle` vs `completed`; **no fabricated break**. 
- **Daily aggregation:** `end_time-start_time`; **completed only**; `end_time IS NOT NULL`; **`end_time>start_time` clamp**; sum; **`end_time-start_time` actual not `goal_minutes`**; active excluded; **zero-fill missing days**; contiguous series; sorted; `from/to`; **daily target optional**. 
- **Timezone boundaries:** TIMESTAMPTZ UTC; `AT TIME ZONE :tz`; **local-calendar-day** in chosen `tz`; session at **23:59:59 vs 00:00:00** local; **UTC vs user tz shift**; DST; **midnight-crossing session** (split vs start-day per chosen semantics); `plan_date` vs `start_time`; `now()` vs `start_time`; **`scheduled_end` ≠ `end_time`.** Verify on `workspace_test`. 
- **Loading/error/idle states**; `ApiError`; no stale. 
- Existing backend suite `tests/` (139 passed baseline per `docs/API_CONTRACTS.md`); preserve. 
- **No changes in Phase 0.**

---

## 13. Open questions for approval
1. **Confirm target = `Workspace frontend`.** (Verified it's the Clerk + vanilla-JS dashboard; `Workspace-new` repo; doc target `Workspace frontend/`.)
2. **New analytics endpoint approval + exact contract** (§5.1): name, `tz`, `from/to`, `duration_seconds` vs `duration_minutes`, `daily_target_minutes`, **midnight splitting vs start-day attribution**, **calendar `tz` default (UTC vs user-local)**, zero-fill, whether `active` counts. 
3. **Feature 1 `session_end`/`deadline`:** additive field on `FocusSessionResponse` **vs** derive from persisted `session_start`+`target_minutes`. **Fix `target_minutes` fallback 120→`session_default_duration_minutes`/`goal_minutes` semantics.** `session_default_duration_minutes`, `session_expiry_grace_minutes` exposure. 
4. **Break state source** (§7.4): derived timetable break **vs** read extension `workspaceBreakState` **vs** document unavailable. (No backend break; no extension changes.) 
5. **Topic source** (no persisted session topic): which timetable `cells` key / `columns_snapshot`; omit when absent. 
6. **Intensity thresholds** (§5.2): **target-based (`study_goals.target_daily_minutes`) vs data-derived quartiles vs hybrid**; confirm deterministic scheme + `daily_target_minutes`. 
7. **Sync interval `SYNC_MS`** + triggers; **server-time sync** method. 
8. **Calendar range**: 365 days / 12 months; **first screenshot** visual confirmation (I cannot view images). 
9. **Current-session `endTime`** display format (localized time vs raw ISO). 
10. Confirm **`workspace_test`** DB + `WORKSPACE_TEST_*`; **Clerk `CLERK_JWKS_URL`** available for auth tests; no secrets in repo. 

---

## 14. Source evidence (read-only; nothing modified)
**Docs:** `docs/CODEBASE_ARCHITECTURE.md`, `docs/API_CONTRACTS.md`, `docs/FILE_STRUCTURE.txt`, `Workspace frontend/docs/**`, `Workspace frontend/README.md`, `ai-backend/README.md`, `ai-backend/API_EXAMPLES.md`, `Workspace-new/ARCHITECTURE_AUDIT.md`, `Workspace-new/SETUP_CHECKLIST.md`.
**Frontend:** `Workspace frontend/local_server.py`, `client/app/app.js`, `client/app/config/{envRuntimeBridge,runtimeConfig,env}.js`, `client/shared/api/httpClient.js`, `client/shared/styles/variables.css`, `client/modules/authentication/services/{tokenProvider,clerkClient,authService}.js`, `.../state/authState.js`, `client/modules/dashboard/index.js`, `.../services/dashboardService.js`, `.../state/dashboardState.js`, `.../contracts/DashboardContracts.js`, `.../components/{SessionTimer,CurrentSession,ConsistencyTracker,ContributionHeatmap,StudyProgress}.js`, `.../components/ConsistencyHeatmap/*`, `.../mock/dashboardMock.js`, `.../styles/dashboard.css`, `.../components/ConsistencyHeatmap/consistencyHeatmap.css`, `client/modules/timetable/{services/timetableService,contracts/timetable.contracts,state/timetableState}.js`, `client/modules/session/README.md`, `Workspace frontend/.env.local`, `.env.example`.
**Backend:** `ai-backend/app/main.py`, `ai-backend/app/core/{auth,database,config,errors,logging,rate_limiting}.py`, `ai-backend/app/api/routes/{session,study_plan,profile,health,...}.py`, `ai-backend/app/services/{session_service,study_plan_service,user_service,profile_service}.py`, `ai-backend/app/repositories/{session_repository,study_plan_repository,user_repository}.py`, `ai-backend/app/models/{requests,responses}.py`, `ai-backend/app/models/db/{session,session_event,daily_study_plan,study_goal,user,study_plan_template,...}.py`, `ai-backend/app/schemas/study_plan.py`, `ai-backend/migrations/versions/*`, `ai-backend/tests/*`, `ai-backend/.env(.example)`.
**Read-only DB:** `workspace_test` `pg_database`, `pg_tables`, `information_schema.columns`, `SELECT count(*)`, `SELECT status,count(*)`, sample reads; `SELECT current_database();`, `SELECT version();`. Main app DB `Workspace` (not modified). PostgreSQL 15.4.
**Git (read-only):** `git status`, `git diff` on `Workspace-new` + nested `Workspace frontend`. **Existing uncommitted changes preserved & untouched:** `ai-backend/...session_service.py`, `study_plan_service.py`, `study_plan_repository.py`, `browser-extension/{background_simple,popup_simple}.js`, `browser-extension/tests/lifecycle/*`, untracked `ai-backend/tests/test_{session_completion_timetable,completed_entry_stability}.py`, `browser-extension/tests/lifecycle/session_break*.test.js`, `.pyc`, `M Workspace frontend`. **No code modified; no DB records modified; no destructive Git; no commits.**
```

---


---

# 15. Implementation Log — Dashboard Backend Integration (approved; minimal targeted changes)

**Phase 0 audit preserved.** **No session-lifecycle rewrite; no Chrome-extension changes; no standalone-CV/voice/temp-frontend changes; no new frameworks/infra; no fabricated data; no duplicate timer; no destructive Git; no commits; existing uncommitted changes preserved.**

## 15.1 Resolutions to §13 open questions (using verified backend conventions)
1. **Target confirmed `Workspace frontend`.**
2. **New analytics endpoint:** `GET /session/analytics/daily-study-time`; `get_current_user`; `claims.sub`; `timezone` (IANA, default `UTC`, 422 invalid); `from`/`to` inclusive (default ~12 months `to-365d`..`today-in-tz`); `duration_seconds`+`duration_minutes`+`sessions_count`; `daily_target_minutes` (`study_goals`); `completion_level`; `thresholds`. **Calendar-day tz = `(start_time AT TIME ZONE :tz)::date`.**
3. **`session_end` additive on `FocusSessionResponse`** = `start_time + COALESCE(goal_minutes, session_default_duration_minutes=60)`, ISO-Z; **NOT `scheduled_end`; NOT `end_time`.** Also additive `end_time`, `session_default_duration_minutes`, `session_expiry_grace_minutes`, `server_time`. **`target_minutes` fallback `120` -> `session_default_duration_minutes=60`.** `duration_minutes`=raw `goal_minutes`. No lifecycle change.
4. **`elapsed_minutes`** fixed: tz-aware UTC `datetime.now(timezone.utc)`, robust `fromisoformat(Z->+00:00)`, no naive-UTC mismatch. Still truncated int; **not** countdown source.
5. **`server_time`** (server ISO-Z) -> frontend `serverOffsetMs`. **Not a second timer.**
6. **Single authority** `session_end` + persisted `start_time`/`goal_minutes`. `remaining=max(0, deadline-(now+offset))`. `progress=clamp((now-start)/(deadline-start))`. No `scheduled_end`. No `tickTimer()` decrement (no-op). No per-second API. **`setInterval(1000)` render-only.** **`SYNC_MS=15000` + `visibilitychange` + `focus` + `online` + on-zero + rely on `complete_expired_sessions`.** No WS. No session create/end from dashboard. **Backend wins.**
7. **`break`:** no backend `'break'`. `session_active=false`. **`break` derived** (no active + timetable `entry_type='break'`/`break_after_id`+`breaks[].duration_minutes`; defensive `scheduled_start/end`). **Not active. Not fabricated.** Extension break NOT read; extension NOT modified. `idle` fallback. **`No active session` + clear stale.**
8. **States `loading|active|completed|break|idle|error`.** `completed` reconciled on resync; `idle` `No active session`; `loading`; `error` `ApiError`, retain last, no fake. (`completed` timer state available; current-session card shows `No active session` when not active.)
9. **`scheduled_end` removed from actual session end.** `CurrentSession.endTime` <- backend `session_end`/`end_time`; `scheduledEnd` separate display-only. `ENDS`. No invented topic/goal. 
10. **Subject** `sessions.subject`/`cells.work.value`; match `/study-plans/timetable` `study_blocks[]` by `timetable_entry_id`. **Topic** optional `cells.topic|description|note|notes|detail|goal`; **not persisted; not invented.** **Goal** `goal_minutes`; `target_minutes`!=goal; `study_goals.target_daily_minutes` for heatmap. **`formatTtTime`/`formatEndTime`.**
11. **Feature 3** `GET /session/analytics/daily-study-time`; **PostgreSQL aggregation** `SUM(GREATEST(EXTRACT(EPOCH FROM (end_time-start_time)),0)) WHERE user_id=:clerk_sub AND status='completed' AND end_time IS NOT NULL AND end_time>start_time AND (start_time AT TIME ZONE :tz)::date=day GROUP BY day`; **`generate_series` zero-fill**; **completed only; `end_time-start_time`, NOT `goal_minutes`, NOT `completed_at`, NOT scheduled; no fabrication; strict isolation.**
12. **Midnight attribution:** **whole session duration attributed to calendar day of `start_time` in `tz`** (NOT split at midnight); matches existing `end-start` summing; total preserved (1-min rounding). 
13. **Intensity thresholds hybrid deterministic (not arbitrary):** level 0=zero; **target-based** `T=study_goals.target_daily_minutes` (`0<m<0.5T->1`,`0.5T<=m<T->2`,`m==T->3`,`m>T->4`) when target; **else data-driven quartiles** of actual NONZERO days (`q1,q2,q3`;`>0->1`,`>=q1->2`,`>=q2->3`,`>=q3->4`,`0->0`). No randomness; no magic constants; raw `duration_minutes`. **`ch-level-0..4`, month/weekday labels, `Less->More`, tooltip, dark green, responsive preserved; `renderConsistencyHeatmap` reused; `mockGetConsistency` replaced.** `HeatmapDay{date,studyHours,targetHours,completionLevel}`. **Growth+monitoring mocks unchanged (out of scope).**
14. **No DB schema change.** No migration. 
15. **`workspace_test`** verified `current_database()`. 
16. **`renderCurrentSession` clears stale**; `No active session`. 

## 15.2 Files changed (implementation)

**Backend (`ai-backend`, targeted additive):**
- `app/models/responses.py` - `FocusSessionResponse` + `end_time`,`session_end`,`session_default_duration_minutes`,`session_expiry_grace_minutes`,`server_time`; new `DailyStudyDay`,`DailyStudyTimeResponse`.
- `app/api/routes/session.py` - `/session/focus/current`: tz-aware `elapsed`,`session_end`,`end_time`,`target_minutes`->default,config,`server_time`; `_parse_iso_utc`,`_iso_z`. New `GET /session/analytics/daily-study-time` (`get_current_user`,`claims.sub`,`from`/`to`/`timezone`,`ZoneInfo`422,`get_daily_study_time`); registered before `/{session_id}`; `get_current_user` import. **`resolve_session_caller`, session create/end, `SessionService`, extension contract unchanged.**
- `app/repositories/session_repository.py` - `get_daily_study_seconds` (`generate_series`+`AT TIME ZONE`+`LEFT JOIN`+`SUM`+zero-fill+isolation). 
- `app/services/session_service.py` - `get_daily_study_time`,`_completion_level`,`_quartile_thresholds`,`daily_target_minutes`; `StudyGoalRepository`. **`_to_session_data`,`create_session`,`update_session`,`complete_expired_sessions`,`check_session_access`,`get_active_sessions_for_user` unchanged; existing uncommitted preserved.**

**Frontend (`Workspace frontend`, nested repo; no extension):**
- `dashboard/services/dashboardService.js` - reuse `httpClient`/`getAccessToken`; `GET /session/focus/current`;`/study-plans/timetable`;`/session/user/{id}`;`/session/analytics/daily-study-time`; `_applyActiveSession`; **remove `mockGetConsistency`**; keep growth/monitoring mocks; `syncActiveSession`,`startSync`,`stopSync`,`SYNC_MS=15000`,`visibilitychange`/`focus`/`online`; `_loadConsistency` (365d,`tz`,`HeatmapDay`,real); `tickTimer` no-op; `setTimerRunning`. 
- `dashboard/components/SessionTimer.js` - read-model; `HH:MM:SS`; blue ring `rgba(59,130,246,1)`; `REMAINING`; `deadlineMs`/`startMs`/`totalSeconds`/`serverOffsetMs`; `setInterval(1000)` render-only; **`tickTimer` not called**; states `loading|active|completed|break|idle|error`; hardcoded `13:56` removed; `destroySessionTimer`. 
- `dashboard/components/CurrentSession.js` - subject/topic-or-description/optional goal/actual `endTime`; `No active session`; clear stale; `scheduledEnd` not used; escape. 
- `dashboard/state/dashboardState.js` - `timer` read-model `status/deadlineMs/startMs/totalSeconds/sessionId/serverOffsetMs`; **`tickTimer` no-op**; `subscribe`; `setCurrentSession(null)`. 
- `dashboard/contracts/DashboardContracts.js` - `CurrentSession`+`TimerState`. 
- `dashboard/index.js` - `startSync(render)`; `stopSync` on logout. 
- **No** change to `ConsistencyHeatmap/*`,`ConsistencyTracker`,`ContributionHeatmap`,`httpClient`,`tokenProvider`,`clerkClient`,`authState`,CSS. `mockGetConsistency` left unused; growth/monitoring mocks still used. 

**Docs:** `docs/DASHBOARD_ARCHITECTURE.md`. 

## 15.3 API contracts modified or added
- **`FocusSessionResponse` additive:** +`end_time`,`session_end`,`session_default_duration_minutes`,`session_expiry_grace_minutes`,`server_time`. **`target_minutes` `120`->`session_default_duration_minutes(60)`.** `elapsed_minutes` corrected. `GET /session/focus/current` path/auth/envelope unchanged; inactive `session_active=false`,`session_start=null`,`target_minutes=60`,...; **no `scheduled_end`; no `session_end` when `start_time` unparseable; no lifecycle change; no `SessionData`/request change.**
- **Added `GET /session/analytics/daily-study-time`.** auth `get_current_user`; `claims.sub`; `from`,`to`,`timezone`; `DailyStudyTimeResponse{success,timestamp,data:{timezone,from,to,days:[DailyStudyDay],daily_target_minutes,thresholds}}`. no body; no `user_id`; 422; 500. 
- **No other contract change. No extension change.**

## 15.4 Database changes
**None.** No migration/schema. PostgreSQL reads `sessions`,`study_goals`,`users`. `workspace_test` `current_database()` verified. (`GET /session/focus/current` triggers existing `complete_expired_sessions` lazy cleanup; not a schema change; a one-time check call applied normal auto-completion to an already-expired test session on `workspace_test`; no production `Workspace`; no fabricated data; no destructive ops.)
## 15.5 Tests executed & actual results (no unexecuted tests claimed)
- **`python -m pytest -q tests` on `workspace_test`: 183 passed, 8 failed.** Relevant subset (`test_session_active_reconciliation`,`test_session_expiry_lifecycle`,`test_study_lifecycle_phase_g`,`test_session_completion_timetable`,`test_completed_entry_stability`,`test_session_guest_contract`,`test_session_ownership_http_postgres`,`test_package4_closure`): **64 passed**. 
- **8 failures PRE-EXISTING** (reproduced on baseline with my 4 edited backend files stashed): `test_package4_api_contracts::test_analyze_youtube_fail_open...` (**TensorFlow native DLL** env); `test_package2_clerk_auth::test_clerk_unconfigured...`, `test_clerk_auth_hardening::test_session_routes_reject_presented_token_when_clerk_unconfigured...`, `test_stage1_readiness_http::test_metrics...when_clerk_unconfigured`, `test_profile_onboarding_phase5::*`(4) (**Clerk-unconfigured vs `ai-backend/.env` `CLERK_JWKS_URL`**; modules unmodified). **Not caused by this implementation.** 
- **`current_database()=workspace_test`** verified before testing; `WORKSPACE_TEST_DATABASE_URL`->`workspace_test`; `WORKSPACE_TEST_DB_NAME=workspace_test`. 
- **Analytics on `workspace_test`:** `SUM(end_time-start_time)` completed-only; **zero-fill**; **366-day contiguous**; `end_time>start_time`; **isolation** (A vs unknown->0); **invalid `timezone`->422**; **ASGI `/session/focus/current`200**+fields; `/session/analytics/daily-study-time`200. 
- **Timezone boundaries (read-only `AT TIME ZONE` + aggregation):** UTC/`America/New_York`/`Asia/Kolkata`; local-calendar-day; `23:59`/`00:00`; total preserved (1-min rounding). 
- **Auth:** `get_current_user`401/503; `resolve_session_caller`401-invalid; guest only Clerk-unconfigured; `claims.sub`; no client `user_id`; `check_session_access`403; `test_package2_clerk_auth`,`test_clerk_auth_hardening`,`test_session_*`. 
- **Frontend `node --check`** OK; **`node --test` `httpClient`,`tokenProvider`:2 passed**; **ad-hoc `node --test`** `_applyActiveSession` session_end vs scheduled_end; clear stale; `session_active=false`; topic/goal not invented; `tickTimer` no-op; break not active:**5 passed** (temp removed). No existing dashboard JS test runner. 
- **Session sync/completion/break** logic + existing backend tests; **popup `/session/start`->`/session/focus/current`->`/end`->auto-complete** via `test_session_*`,`test_study_lifecycle_phase_g`. 
- **Not run:** real Clerk browser E2E; `browser-extension` tests (read-only; out of scope); **not fabricated.** 

## 15.6 `workspace_test` protocol
`SELECT current_database();`->`workspace_test` BEFORE testing/modifying records; STOP otherwise; `WORKSPACE_TEST_DATABASE_URL`+`WORKSPACE_TEST_DB_NAME=workspace_test`; fail-closed; `pytest -q tests`; no destructive; don't target `Workspace`; no dummy data; no fabricated analytics; no second timer; no `scheduled_end`; Clerk `claims.sub`; no extension/layer changes; no lifecycle rewrite; preserve uncommitted; no commits.

## 15.7 Remaining issues / honest limitations
- `session_end` null if `start_time` unparseable; frontend falls back `startMs + target_minutes*60000`, **not** `scheduled_end`. 
- `target_minutes=goal_minutes or 60`; `goal_minutes` nullable->no goal shown; **auto-complete `session_end + session_expiry_grace_minutes(15)`** distinct from displayed `session_end`. 
- `elapsed_minutes` truncated int + request-time; countdown doesn't rely on it. 
- **No backend `break`.** `break` best-effort timetable; `/study-plans/timetable` `breaks[]` lacks break times; reliable window would need `GET /study-plans/daily` `entry_type='break'` `start/end` (**additive future, not added**) or reading extension break (**not allowed**). No fabricated break. 
- No persisted session `topic`; optional timetable `cells`. 
- `duration_minutes=floor(seconds/60)`. `end_time-start_time`. **start-day attribution**, not midnight splitting. 
- Monday-first `renderHeatmapGrid` vs screenshot week start not re-verified (no image input). 
- **Growth/monitoring mocks unchanged (out of scope).** 
- **Pre-existing 8 backend failures** (TensorFlow DLL + Clerk `.env`); temp `frontend/`,standalone `app/`,voice `backend/`,extension untouched; no migration; no commits. 
- **Screenshot note:** images not visible (no image input); implemented from verified component structure + textual spec; confirm visual details. 
