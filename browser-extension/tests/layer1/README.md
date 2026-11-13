# Layer 1 Regression Tests (Manifest V3 Extension)

## Scope
Automated deterministic regression tests for **Layer 1** (local domain-based distraction detection/enforcement) in `browser-extension/background_simple.js`.

Covered production behaviors:
- `hostnameMatches()` and `classifyDomain()` (domain/subdomain/boundary/normalization/error/internal URL handling)
- Tab event to enforcement flow (`setupTabListeners` → `handleTabChange` → `enforceLayer1Block`)
- Blocked/allowed/unknown/mixed-content handling (per current implementation)
- `chrome.tabs.remove`, notifications, badge/count updates, `processingTabs` dedupe, `blockedSitesList`
- Asynchronous duplicate-event/race behavior (controllable Chrome API promises)
- Multi-tab independence and shared-state isolation
- Chrome API failure handling and recoverability
- Backend/Layer 2 independence for non-YouTube blocked domains (including fetch failures), while preserving the intentional active-session/lifecycle gate

## Harness (`layer1_harness.js`)
- Loads **actual production code**: `browser-extension/background_simple.js` and `youtube_utils.js` into a Node `vm` context (no reimplemented Layer 1 logic).
- Exposes the real `WorkSpaceMonitor` instance (`globalThis.__monitor`) for direct inspection/calls.
- Mocks Chrome APIs: `tabs` (get/update/remove/query + listeners), `notifications.create`, `action.setBadgeText/setBadgeBackgroundColor`, `runtime` (getURL/sendMessage/onMessage), `storage.session/local`, `scripting.executeScript`.
- Captures observable API calls (`calls.*`) and in-memory tab store; supports per-test behavior overrides (e.g. delayed/rejected `tabs.remove`, notification/badge failures).
- Stubs `fetch` by default (health, `/analyze/youtube`, debug, session endpoints) and records calls; init/warmup fetches are cleared before assertions so tests can verify Layer 1 independence deterministically.
- Sets session active (`sessionActive=true`, `lifecycleState='ACTIVE'`) and resets mutable enforcement state by default for isolation (tests can override to validate gate behavior).

## Running tests
From `Workspace-new/browser-extension`:

```bash
# Individual groups
node --test tests/layer1/domain_classification.test.js
node --test tests/layer1/enforcement.test.js
node --test tests/layer1/notifications_badge.test.js
node --test tests/layer1/duplicate_events.test.js
node --test tests/layer1/multi_tab.test.js
node --test tests/layer1/failure_handling.test.js
node --test tests/layer1/backend_independence.test.js

# All Layer 1 tests
node --test tests/layer1/*.test.js
```

Prerequisites: Node.js (tested with v22.x, built-in `node:test`/`node:assert`), no network/DB/backend required.

## Adding a new regression test
1. Reproduce the scenario against **production** behavior (event handler or public method on `WorkSpaceMonitor`).
2. Boot a fresh worker via `bootLayer1Worker(...)` in the test to isolate state.
3. Configure only necessary Chrome/fetch behaviors (prefer controllable promises over timers for races).
4. Assert observable outcomes: API call args/count/order (where deterministic), tab IDs, counts/lists/maps, guard cleanup, and absence of unintended calls (e.g. `/analyze/youtube`).
5. Avoid fixed sleeps; await the production promise(s) or deterministic microtask boundaries.

## Known limitations (VM tests)
- Not real Chromium/MV3 execution: no actual service-worker suspension, real `chrome.tabs`/notifications UI, permission enforcement, or browser navigation side effects.
- `chrome.storage.session/local`, `fetch`, and listener dispatch are mocked approximations.
- Init/warmup and lifecycle restore run in a stubbed environment; some startup paths are simplified for determinism.
- Cannot prove OS-level notification rendering or real badge UI—only API interactions and state.
- Async ordering of listener-invoked handlers vs internal awaits can differ from the browser; prefer direct handler calls for determinism when validating state transitions.

## Requires real-browser (Playwright/manual) later
- End-to-end blocked-tab removal and user-visible outcomes in Chrome.
- MV3 service worker lifecycle/suspension/restart behavior.
- Real popup/background messaging and permission-gated APIs.
- Cross-layer behavior under real network timing and actual YouTube navigation.
