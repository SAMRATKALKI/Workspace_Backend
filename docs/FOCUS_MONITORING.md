# WorkSpace — Focus Monitoring Engine & Session-Level Focus Score

**Status:** Implemented (MVP). NOT yet manually verified end-to-end with a real
webcam + real Clerk session. See "Manual tests still requiring verification."

> The score originates from **real camera observations, real session timing and
> real persisted data.** No dummy camera data, no fabricated focus scores, no
> simulated monitoring. Camera frames are processed **locally** in the browser
> (MediaPipe) and are **never uploaded** to FastAPI nor stored in PostgreSQL.

---

## 1. What was implemented

### Isolated frontend subsystem — `Workspace frontend/client/modules/focus-monitor/`
Vanilla JS ES modules. No React/framework. Independent files:

| File | Responsibility |
|---|---|
| `focus-config.js` | All tunable thresholds in one place (no scattered magic numbers). `FocusStates`, `FaceStates`, `GazeDirections`, `DEFAULT_FOCUS_CONFIG`, `createFocusConfig`. |
| `focus-monitor.js` | `FocusMonitor` engine: camera init (`getUserMedia`), MediaPipe Face Landmarker load (dynamic CDN, existing convention), per-frame local processing, structured observations, camera failure handling, `stop()` releases **all** tracks, tab-suspension handling, single-instance. |
| `focus-analyzer.js` | Deterministic, testable `FocusAnalyzer` + pure `estimateHeadPose`, `estimateGaze`, `eyeAspectRatio`, `landmarkConfidence`. |
| `focus-metrics.js` | `FocusMetricsTracker` + `computeFocusScore`. Non-overlapping monotonic intervals, gap→UNKNOWN, break pause, restore, NULL score. |
| `focus-api.js` | Existing authenticated `httpClient`. Only aggregated durations. No frames. No per-frame calls. |
| `focus-consent.js` | `appConsent`, `browserCameraPermission`, `enableFocusMonitoring`, `releaseStreamTracks`. |
| `focus-monitor-service.js` | `FocusMonitorService` (`focusMonitorService` singleton): session-lifecycle integration, ~30s checkpointing, finalize-on-completion, restore-on-refresh, retry, break, logout. |
| `index.js` | Public module surface. |

### Computer vision architecture
- **MediaPipe Face Landmarker** (`@mediapipe/tasks-vision`, `runningMode:'VIDEO'`, `numFaces`=2 to *detect* multiplicity, `minFaceDetectionConfidence`/`minFacePresenceConfidence`/`minTrackingConfidence`). Facial landmarks + **iris** landmarks (478 total; canonical indices 468–477). Model/WASM from CDN (existing convention). Frames are processed on-device; a small local 16×9 canvas samples **mean luma only for a lighting heuristic** — pixels never leave the device.
- Observations are **throttled** (`observationIntervalMs`), not per-frame API calls. Observation shape is structured (no images).
- **Head pose** (approximate, deterministic): yaw (nose horizontal offset vs eye midline + mouth cross-check, scaled), pitch (nose vertical ratio vs eye→chin span, `pitchReferenceRatio`), roll (eye-line angle).
- **Gaze** (approximate, NOT precise eye tracking): per-eye iris-center offset inside eye box, averaged, thresholded `gazeHorizontalThreshold`/`gazeVerticalThreshold`, minus `gazeCenterOffset*` + manual `setGazeBaseline` calibration, to `CENTER|LEFT|RIGHT|UP|DOWN|UNKNOWN`. Webcam-positioning bias + calibration limitations are accounted for via offsets + conservative thresholds; accuracy is intentionally MVP.
- **Blinks:** Eye Aspect Ratio `EAR = (||p2-p6||+||p3-p5||)/(2||p1-p4||)`. `eyeClosedEarThreshold`/`eyeOpenEarThreshold` hysteresis. Closed→open ≤ `blinkMaxDurationMs` = **normal blink**: NOT distraction, NOT penalized, not counted as away. Sustained closure > `eyeClosureUnknownMs` → UNKNOWN. Blink frequency is **not** in the score. Brief gaze suppression during blink.
- **Multiple faces:** only exactly one face is tracked; `faceCount>1` → UNKNOWN (never silently track wrong person).
- **Poor lighting:** mean luma outside `[minFrameBrightness,maxFrameBrightness]` → UNKNOWN.
- **Confidence:** derived `landmarkConfidence` (finite, count, face-size) + MediaPipe thresholds; below `minLandmarkConfidence` → UNKNOWN.
- **Camera unavailable / permission denied / revoked / track ended:** NOT claiming active; UNKNOWN observations; never AWAY.
- **MediaPipe fails to load / per-frame error / processing interruption / tab hidden / browser tab suspension:** report monitoring failure; UNKNOWN; never distraction.

### Attention classification (deterministic; `FocusAnalyzer`)
- **FOCUSED:** face present; exactly one face; sufficient confidence; head ~oriented toward screen (`|yaw|≤headYawThresholdDeg`, `|pitch|≤headPitchThresholdDeg`, `|roll|≤headRollThresholdDeg`); gaze CENTER; not sustained eye closure; not interrupted. Normal blinks don't break FOCUSED.
- **AWAY:** sustained (≥`awayPersistenceMs`) sustained head deviation OR sustained gaze deviation OR face missing ≥ `faceMissingPersistenceMs`/`faceDisappearanceThresholdMs` (and ≥`awayPersistenceMs`). Short glances + ordinary blinks are **not** AWAY.
- **UNKNOWN:** camera unavailable; poor lighting; insufficient confidence; insufficient landmarks; multiple faces; sustained eye closure; processing interruption; MediaPipe/camera failure. **Unknown is never treated as distraction.**
- **Persistence hysteresis** to avoid reacting to brief movements (`awayPersistenceMs`, `faceMissingPersistenceMs`, `focusRecoveryMs`).

### Focus metrics (`FocusMetricsTracker`)
- Tracks monitoring duration; accumulates **focused**, **away**, **unknown** durations (non-overlapping, no second counted twice; attribution to state at interval start; out-of-order/zero-length ignored).
- **Monotonic clock** (`performance.now()`); timestamp correctness across refresh by restoring persisted totals; wall-clock not used for elapsed math.
- Processing gaps (`maxObservationGapMs`) and hidden-tab spans → UNKNOWN.
- Break/not-monitored spans **not counted** (`pause`/`resume` resets timeline).
- `monitoringDurationSeconds == focused + away + unknown`.
- **Focus Score = focused / (focused + away) × 100; unknown EXCLUDED; NULL when no valid (focused+away).**
- Camera failures & processing interruptions → UNKNOWN, not away; blinks not away.

### Session lifecycle integration (`FocusMonitorService`)
- Consumes the **existing** session lifecycle. **Does not create/start/complete sessions.** Uses existing `GET /session/focus/current` + `GET /session/{id}` via `dashboardService` → `syncSession(...)`. Uses the **actual backend session ID**.
- `dashboardService._applyActiveSession` calls `focusMonitorService.syncSession({active, sessionId, isBreak})`. Existing 15s polling reused; **no WebSockets**; **no per-frame API**.
- Monitoring **only** when `active && sessionId && consent && !isBreak && !finalized`.
- **Break periods not monitored** (paused; paused span not counted; backend breaks complete the session → no active session → stop).
- **Exactly one active monitoring instance** (singleton + `_activeSessionId` + `_starting` + `_running` guards).
- **Session changed** → stop old (finalize old), start new. **Session cancelled/not active** → stop + preserve partial.
- **Periodic checkpointing** ~`checkpointIntervalMs=30000`; full aggregate (not delta) idempotent `PUT`. **Restore persisted aggregate** on dashboard refresh (`GET .../focus-metrics`, `!is_finalized`). **Retain pending aggregate + retry safely** on network failure. **Unexpected tab close:** `pagehide`/`beforeunload` best-effort **Clerk-authenticated `fetch(keepalive:true)` checkpoint** (NOT finalization). Last valid checkpoint preserved; incomplete period not represented as fully monitored (`status='checkpoint'` vs `'final'`).
- **Finalize when backend confirms session completion** (`GET /session/{id}` `status=='completed'`, or no-active signal); `POST .../finalize`. **Repeated finalization safe** (`_finalizedSessions` + `_finalizing` + server UNIQUE + idempotent upsert; no duplicate records). **Partial checkpoint never marks final.** Repeated `syncSession(active:false)` safe.
- **Only aggregated metrics sent; no camera frames.**
- **Logout:** `focusMonitorService.stopAll()` + `appConsent.clearLocal(userId)`; stops camera; clears local user/session state. Camera released on stop/finalize/disable/logout.

### Dashboard wiring (minimal, preserves existing)
- `dashboard/components/FocusMonitoring/FocusMonitoringContainer.js` rewritten to session-gated panel + consent UI; **no auto-start camera on render**; panel re-render safe.
- `dashboard/services/dashboardService.js`: `refreshConsent`, `syncSession`, no session-lifecycle changes.
- `dashboard/index.js`: render no longer tears down monitoring on re-render (single instance; refresh safe); logout stops + clears.
- Existing `cameraService`, `faceDetectionService`, `focusMonitoringState`, `WebcamPreview`, `FaceLandmarkOverlay`, `MonitoringStatus`, `FocusMonitoring.js`, contracts, CSS left intact (not removed). No Layer 1/Layer 2 changes.

---

## 2. Camera permission flow (three distinct states)

1. **Application-level consent** — persisted per verified user; **not** browser permission.
   - Backend `user_profiles.focus_monitoring_consent` (BOOLEAN NOT NULL DEFAULT FALSE) + `focus_monitoring_consent_at`, **Clerk-authenticated** `GET/PUT /profile/focus-monitoring`. Optional localStorage mirror `ws_focus_monitoring_consent:<clerkUserId>`. Not trusting client user IDs.
2. **Browser-level camera permission** — controlled by the **browser**, scoped to **origin**; `navigator.permissions.query({name:'camera'})`; `getUserMedia`; **cannot be silently granted**; revoked/denied → ask user to restore via browser site settings. Not the same as app consent.
3. **Current camera stream availability** — engine-owned live track; `track.onended`, `_cameraTrackEnded`; distinct from permission.

### First-time flow (login/onboarding; Focus Monitoring panel on dashboard)
1. Clerk sign-in. Check app-level consent. If not configured → explanation + explicit **`Enable Focus Monitoring`** button.
2. On click (user gesture) → `getUserMedia()` → Chrome native prompt. On grant → persist app-level consent → **release stream if no active study session**.
### Subsequent logins
- Consent recorded → no setup prompt; no unnecessary permission request; re-check browser permission + stream. Revoked → message + restore via browser controls. **`Disable Focus Monitoring`** app-level opt-out (stops camera; clears).
- Camera **only active during an actual study session** (or transient during one-time setup, then released).

### Privacy
- Camera frames never uploaded to FastAPI; never stored in PostgreSQL; CV local; no offscreen-extension camera; no new infra; all tracks stopped on stop; appropriate monitoring status shown.

---

## 3. Database schema / migration

**Migration** `ai-backend/migrations/versions/f1a2b3c4d5e6_focus_monitoring.py` (Alembic; `down_revision=e7f8a9b0c1d2`). Additive; nothing destructive. Apply: `alembic upgrade head`. ORM `app/models/db/session_focus_metrics.py`, `app/models/db/user_profile.py`.

```sql
CREATE TABLE session_focus_metrics (
    id BIGSERIAL PRIMARY KEY,
    session_id VARCHAR NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    focus_score DOUBLE PRECISION NULL,                 -- NULL when no valid observations
    monitoring_duration_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
    focused_duration_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
    away_duration_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
    unknown_duration_seconds DOUBLE PRECISION NOT NULL DEFAULT 0,
    status VARCHAR(16) NOT NULL DEFAULT 'checkpoint',  -- 'checkpoint' | 'final'
    is_finalized BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_session_focus_metrics_session_id UNIQUE (session_id),
    CONSTRAINT ck_session_focus_metrics_score_range CHECK (focus_score IS NULL OR (focus_score >= 0 AND focus_score <= 100)),
    CONSTRAINT ck_session_focus_metrics_durations_nonneg CHECK (monitoring_duration_seconds >= 0 AND focused_duration_seconds >= 0 AND away_duration_seconds >= 0 AND unknown_duration_seconds >= 0),
    CONSTRAINT ck_session_focus_metrics_duration_consistent CHECK (abs(monitoring_duration_seconds - (focused_duration_seconds + away_duration_seconds + unknown_duration_seconds)) <= 0.5),
    CONSTRAINT ck_session_focus_metrics_status CHECK (status IN ('checkpoint','final'))
);
CREATE UNIQUE INDEX ix_session_focus_metrics_session_id ON session_focus_metrics(session_id);

ALTER TABLE user_profiles ADD COLUMN focus_monitoring_consent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE user_profiles ADD COLUMN focus_monitoring_consent_at TIMESTAMPTZ NULL;
```
PostgreSQL remains the system of record. No new database. No frames stored. No user_id on the focus table; **ownership derived from `sessions.user_id` == verified Clerk `sub`.**

**Duration consistency:** `monitoring == focused + away + unknown`; server **recomputes** monitoring + **recomputes focus_score** from durations (reproducible); validates client-supplied totals/score within tolerance; rejects negative/NaN/Infinity; `focus_score` NULL if `focused+away==0`.

---

## 4. Backend API changes

New router `app/api/routes/session_focus.py` (registered in `app.main`). **All require valid Clerk auth** (`get_current_user`, 503 if Clerk unconfigured, 401 otherwise). Identity = verified `claims.sub`; **no client user ID trusted**; **session ownership** `sessions.user_id == claims.sub` else 404. No new session lifecycle.

| Endpoint | Purpose |
|---|---|
| `PUT /session/{session_id}/focus-metrics` | Idempotent **checkpoint** upsert (`status` stays `checkpoint`; never downgrades `final`). 422 on invalid/inconsistent. |
| `POST /session/{session_id}/focus-metrics/finalize` | **Finalize** (`status='final'`,`is_finalized=true`); idempotent; no duplicates. |
| `GET /session/{session_id}/focus-metrics` | Summary for verification (or `null`). |
| `GET /profile/focus-monitoring` | App-level consent. |
| `PUT /profile/focus-monitoring {consent}` | Grant/disable app-level consent. |

Service `app/services/session_focus_service.py`, repository `app/repositories/session_focus_metrics_repository.py`, schemas `app/schemas/session_focus.py`. Idempotent `INSERT ... ON CONFLICT (session_id) DO UPDATE`. **No camera frames accepted.**

**Supporting fix:** `app/core/errors.py` adds a JSON-safe `RequestValidationError` handler (NaN/Infinity in `input` no longer breaks 422 serialization). Existing handlers preserved.

---

## 5. Focus score calculation
```
Focus Score = (Focused Duration / Valid Monitoring Duration) * 100
Valid Monitoring Duration = Focused Duration + Away Duration
```
- Unknown **excluded**. Non-overlapping. Blinks not away. Camera failures not away. Unknown not distraction.
- **NULL** when no valid observations (not zero). Reproducible from persisted durations; server recomputes; range 0..100.
- Example: focused 90, away 10, unknown 5 → valid 100 → **90**.

---

## 6. Automated tests actually executed
- **Backend** (`pytest`, real PostgreSQL `workspace_test`, verified `SELECT current_database();` → `workspace_test`, unique rows + cleanup; Clerk boundary stubbed; no Layer1/2):
  `ai-backend/tests/test_session_focus_metrics.py` → **5 passed**: idempotent checkpoint+finalize+no-duplicate+no-downgrade; score=90/unknown-excluded; **NULL score**; reject inconsistent/negative/NaN/invalid-score; ownership+auth+no-trusted-user-id; consent persistence.
  Full suite: **191 passed**; **11 pre-existing** failures also present at baseline + environmental (10 baseline + `test_package4_api_contracts::test_analyze_youtube_fail_open...` due to Layer-2 TensorFlow DLL load in this sandbox + `Youtube-Video-Filter/model.py`; **not introduced by this change**; Layer 1/Layer 2 untouched). No mocked substitution for manual verification.
- **Frontend** (`node --test`): `tests/focusAnalyzer.test.mjs`, `tests/focusMetrics.test.mjs` + existing. **30 passed** incl. deterministic classification, EAR/blink, sustained-closure→UNKNOWN, camera→UNKNOWN, multiple-faces→UNKNOWN, poor-lighting→UNKNOWN, persistence, short-glance/blink not AWAY, non-overlapping/no-double-count, gap→UNKNOWN, NULL score, break pause, restore.
- **Not** run as DB-backed against any DB other than `workspace_test`; `SELECT current_database()` verified.

## 7. Manual tests still requiring YOUR verification (not claimed end-to-end)
Do **not** consider this verified end-to-end. Perform with a **real Chrome + webcam + real Clerk session + real extension-started session + real PostgreSQL**:

See exact steps + SQL in **Section 8/9**. Confirm: Test1 consent; Test2 subsequent login no prompt; Test3 real session auto-start + real observations + head left/right + look away + return; Test4 completion stops + finalizes + camera released + one record; Test5 DB; Test6 failures (denied, revoked, brief face loss, look away, refresh, completion, duplicate completion, camera unavailable).

**MVP limitation:** dashboard must remain open; hidden tab → UNKNOWN, not distraction; incomplete period not a fully monitored session; persistence preserved via checkpoints.

---

## 8. Exact manual testing instructions (Primary acceptance)

Prereqs: PostgreSQL `Workspace` (dev) reachable; backend `ai-backend` on `:8000` with Clerk configured (`CLERK_JWKS_URL`,`CLERK_JWT_ISSUER`); `alembic upgrade head`; dashboard `Workspace frontend` on `:3000`; **real Chrome + real webcam**; real Clerk user; real Chrome extension (unmodified); **backend DB = real session DB** (for inspection, read-only). **Keep dashboard open.**

### DB safety first
```sql
SELECT current_database();
```
Only proceed intentionally. For any DB-backed test/mutation, the expected **test** DB is `workspace_test`; **stop if not**. Never run destructive ops on dev.

### Test 1 — Initial camera consent
1. Log in with a user who has NOT configured Focus Monitoring. (Optionally verify: `SELECT focus_monitoring_consent FROM user_profiles WHERE user_id=(SELECT id FROM users WHERE clerk_user_id='<CLERK_SUB>');` → `f`.)
2. Open dashboard. Verify **Focus Monitoring** explanation appears + **`Enable Focus Monitoring`** button. **No camera started yet.**
3. Click `Enable Focus Monitoring`. Grant Chrome's native camera prompt.
4. Verify app consent recorded (`focus_monitoring_consent = t`, `focus_monitoring_consent_at` set). **Verify camera stream released if no study session active** (Chrome camera indicator off).

### Test 2 — Subsequent login
1. Log out. 2. Log in again. 3. Verify **no setup prompt, no camera permission request**; app recognizes existing consent + browser permission. (`GET /profile/focus-monitoring` → `consent:true`.) 4. Verify **Disable Focus Monitoring** available.

### Test 3 — Real study session
1. Open dashboard; ensure camera permission already granted. 2. Start a **real** study session via **existing Chrome extension popup**. 3. Verify dashboard detects actual active session (session id). 4. **Camera processing starts automatically; no new permission prompt.** 5. Sit facing screen. 6. Move head left/right. 7. Look away a few seconds. 8. Move back. 9. Verify actual observations generated (status/attention changes; nothing fabricated). **Monitoring status shown; never claims active if camera/engine failed.**

### Test 4 — Session completion
1. Continue session. 2. Let existing lifecycle complete session. 3. Verify monitoring stops. 4. Verify **final metrics persisted**. 5. **Camera tracks released.** 6. Exactly **one** `session_focus_metrics` row for that session, `status='final'`,`is_finalized=true`.

### Test 5 — Database verification → Section 9.

### Test 6 — Failure scenarios
- Camera permission denied → monitoring unavailable; UNKNOWN; **no fabricated score**; app consent not silently granted.
- Camera permission revoked → ask restore via browser controls; track-ended → CAMERA_UNAVAILABLE; UNKNOWN; not away.
- Face disappears temporarily → `faceMissingPersistenceMs`; not immediate distraction; recovers.
- User looks away → sustained → AWAY; back → FOCUSED. Blinks not penalized. Poor lighting → UNKNOWN.
- **Dashboard refresh during active session** → restores persisted aggregate; metrics not reset; still one instance.
- **Session completion while monitoring** → finalize + release camera.
- **Duplicate completion notification** → no duplicate finalization/record.
- Camera unavailable → UNKNOWN time; not away; **no valid observations → NULL focus_score**.
- Break periods → not monitored. Logout → camera stopped + local state cleared. Network failure → pending aggregate retained + retried safely.

## 9. Exact SQL queries (real implemented schema; `<SESSION_ID>` = `sessions.id`, `<CLERK_SUB>` = `sessions.user_id`)

```sql
SELECT current_database();                                   -- safety first

-- session + ownership
SELECT s.id AS session_id, s.user_id AS clerk_sub, s.subject, s.status,
       s.start_time, s.end_time, s.goal_minutes, s.timetable_entry_id
FROM sessions s WHERE s.id = '<SESSION_ID>';

-- full focus record
SELECT session_id, focus_score,
       monitoring_duration_seconds, focused_duration_seconds,
       away_duration_seconds, unknown_duration_seconds,
       status, is_finalized, created_at, updated_at
FROM session_focus_metrics WHERE session_id = '<SESSION_ID>';

-- convenience: session + focus
SELECT s.id, s.user_id, s.status, s.start_time, s.end_time,
       m.focus_score, m.monitoring_duration_seconds, m.focused_duration_seconds,
       m.away_duration_seconds, m.unknown_duration_seconds, m.status AS focus_status,
       m.is_finalized, m.created_at, m.updated_at
FROM sessions s LEFT JOIN session_focus_metrics m ON m.session_id = s.id
WHERE s.id = '<SESSION_ID>';

-- duration consistency
SELECT session_id, monitoring_duration_seconds,
       (focused_duration_seconds + away_duration_seconds + unknown_duration_seconds) AS sum_parts,
       monitoring_duration_seconds - (focused_duration_seconds + away_duration_seconds + unknown_duration_seconds) AS diff
FROM session_focus_metrics WHERE session_id = '<SESSION_ID>';

-- score reproducible from durations (unknown excluded; NULL when no valid)
SELECT session_id, focus_score,
       CASE WHEN (focused_duration_seconds + away_duration_seconds) > 0
            THEN round(focused_duration_seconds / NULLIF(focused_duration_seconds + away_duration_seconds, 0) * 100, 3)
       END AS recomputed_focus_score
FROM session_focus_metrics WHERE session_id = '<SESSION_ID>';

-- no duplicate records for same session
SELECT session_id, count(*) FROM session_focus_metrics GROUP BY session_id HAVING count(*) > 1;

-- app-level consent
SELECT u.clerk_user_id, p.focus_monitoring_consent, p.focus_monitoring_consent_at
FROM user_profiles p JOIN users u ON u.id = p.user_id WHERE u.clerk_user_id = '<CLERK_SUB>';
```

**Reported values:** session id `sessions.id`; `focus_score`; `monitoring_duration_seconds`; `focused_duration_seconds`; `away_duration_seconds`; `unknown_duration_seconds`; `created_at`; `updated_at`; `status`/`is_finalized`. (No camera frames stored.)
