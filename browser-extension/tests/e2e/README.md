# Playwright E2E Browser Tests (WorkSpace Extension, Step 3)

Real Chromium browser tests for the actual unpacked WorkSpace Manifest V3 extension.

## Scope (Step 3 initial)
- **Layer 1:** blocked domain tab removal in browser, allowed/safe non-blocked domain remains open.
- **Layer 2:** distraction classification -> redirect to educational restore target, backend `ERROR` classification -> fail-open (tab remains).

Uses deterministic routed mock pages and a deterministic local HTTP mock backend (`127.0.0.1:8000`) matching the production API contracts. No live websites, no real backend, no live ML.

## Prerequisites
- Node.js (tested with v22.x)
- npm
- Working directory: `Workspace-new/browser-extension`
- Playwright Chromium browser installed
- Local port **8000** must be available (mock backend binds `127.0.0.1:8000` because production extension URLs are hardcoded to `http://localhost:8000`)
- A display/GUI environment for headed Chromium (baseline). On headless Linux servers, run under `xvfb-run` (documented prerequisite) or with a display server.

## Install
```bash
cd Workspace-new/browser-extension
npm install
npx playwright install chromium
```

## Run
```bash
# Headed (baseline config)
npm run test:e2e

# Explicitly headed
npm run test:e2e:headed

# Single spec
npx playwright test tests/e2e/layer1.spec.js
npx playwright test tests/e2e/layer2.spec.js
```

## Reports, traces, screenshots
- Playwright HTML report: `playwright-report/` (`npx playwright show-report`)
- Test artifacts/output: `test-results/` (screenshots on failure, traces/video per config)
- Per-test attachments include mock backend request history, diagnostics, and extension/service-worker state snapshots.

## How it works
- Launches persistent Chromium with `--disable-extensions-except` / `--load-extension` pointing to the real `browser-extension/` directory and an isolated temporary user-data dir.
- Detects the actual MV3 service worker (`background_simple.js`) and derives extension ID from its URL.
- Installs deterministic page routes for `instagram.com` and `youtube.com` URLs while preserving real hostnames/URLs observed by the extension.
- Starts deterministic mock backend on port 8000 implementing `/health`, `/analyze/youtube`, `/session/start`, `/session/{id}/end`, `/debug/layer2/event`.
- Activates session through the real production background flow (`start_session` message -> warm readiness + backend session creation) using the mock backend; no production code or lifecycle checks are bypassed.
- Asserts final browser state (tab closed/URL redirected/tab remains), not only network calls.

## Limitations (not proven here)
- Not comprehensive: no extensive multi-tab/concurrency, cross-layer concurrency, service-worker suspension/restart stress, or broad scenario matrix (deferred to Step 4).
- Warm-readiness depends on mock responses for warmup video IDs; tests avoid warmup IDs in assertions.
- `example.com` is used as a non-blocked/non-YouTube safe page (UNKNOWN_DOMAIN in production) to verify Layer 1 does not remove the tab; it is not asserted as a configured `ALLOWED_DOMAIN`.
- Real OS notification rendering is not asserted (only browser/tab state and extension behavior).
- Environment-dependent: requires port 8000 free and a display-capable headed Chromium run.
