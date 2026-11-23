'use strict';
/**
 * Active-session reconciliation — Node VM tests against the real
 * `browser-extension/background_simple.js` (reconcileExistingSession +
 * startSession conflict recovery).
 *
 * Covers:
 *  - Reconciliation adopts a valid backend active session: ACTIVE, session
 *    metadata + deadline restored, runtime persisted, existing tabs
 *    evaluated (enforcement activated).
 *  - Same-ID verification is idempotent when already enforced.
 *  - Backend "no active session" clears a stale local adoption (READY).
 *  - Backend error while a session is believed active → explicit ERROR.
 *  - startSession on network timeout reconciles with the backend instead of
 *    abandoning the session (no second /session/start).
 *  - startSession on 409-style conflict recovers via reconciliation
 *    (no duplicate session).
 *  - startSession with 409 and no backend session → error path, no adoption.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');

const ADOPTED_SESSION_ID = 'session_deadbeef0000000011111111111111';
const CONFLICT_ERROR = 'An active session already exists for this user';
const ACTIVE_SESSION_RUNTIME_KEY = 'workspaceActiveSessionRuntime';

function adoptedFocusCurrent(id = ADOPTED_SESSION_ID, subject = 'Adopted Study', goalMinutes = 45) {
  return {
    success: true,
    session_active: true,
    session_start: new Date(Date.now() - 5000).toISOString(),
    session_id: id,
    subject,
    duration_minutes: goalMinutes,
    timetable_entry_id: null,
    elapsed_minutes: 1,
    target_minutes: goalMinutes,
    distractions_blocked: 0,
    productivity_score: 0.0,
  };
}

function createMockChrome() {
  const state = {
    alarms: new Map(),
    alarmListeners: [],
    notifications: [],
    tabsQueryCount: 0,
    sessionSet: [],
    sessionRemoved: [],
    localSet: [],
    localRemoved: [],
    runtimeSends: [],
  };
  const listeners = { onMessage: [], onUpdated: [], onActivated: [], onCreated: [], onRemoved: [] };
  const chrome = {
    storage: {
      session: {
        set: async (obj) => { state.sessionSet.push(obj); },
        get: async () => ({}),
        remove: async (keys) => { state.sessionRemoved.push(keys); },
      },
      local: {
        set: async (obj) => { state.localSet.push(obj); },
        get: async () => ({}),
        remove: async (keys) => { state.localRemoved.push(keys); },
      },
    },
    alarms: {
      create: (name, info) => { state.alarms.set(name, info && info.when); },
      onAlarm: { addListener: (fn) => state.alarmListeners.push(fn) },
      getAll: async () => [],
      clearAll: async () => {},
      clear: async () => {},
    },
    runtime: {
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      sendMessage: async (msg) => { state.runtimeSends.push(msg); },
      getURL: (p) => `chrome-extension://test/${p}`,
    },
    tabs: {
      get: async (id) => ({ id, url: 'https://example.com/' }),
      query: async () => { state.tabsQueryCount += 1; return []; },
      update: async (id, props) => ({ id, ...props }),
      remove: async () => {},
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
      onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
      onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
      onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) },
    },
    notifications: { create: (id, opts) => { state.notifications.push({ id, ...(opts || {}) }); } },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  };
  return { chrome, state, listeners };
}

function createMockFetch({
  focusCurrent = { success: true, session_active: false },
  startConflict = false,
  startNetworkError = false,
  startSessionId = 'session_new0000000000000000022222222',
  onStartAttempt = null,
} = {}) {
  const state = { calls: [] };
  const getFocus = () => (typeof focusCurrent === 'function' ? focusCurrent() : focusCurrent);
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    state.calls.push({ url, method, body: init.body });
    if (url.endsWith('/session/focus/current') && method === 'GET') {
      return { ok: true, status: 200, json: async () => getFocus() };
    }
    if (url.endsWith('/study-plans/timetable')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: {
            study_blocks: [
              { id: 'block_physics_1', subject: 'Physics', scheduled_start: '10:00', scheduled_end: '11:30', duration_minutes: 90, completed: false, break_after_id: 'break_1' },
              { id: 'block_chem_2', subject: 'Chemistry', scheduled_start: '11:45', scheduled_end: '13:00', duration_minutes: 75, completed: false, break_after_id: null },
            ],
            breaks: [{ id: 'break_1', duration_minutes: 15 }],
            next_study_block: { id: 'block_physics_1', subject: 'Physics', duration_minutes: 90 },
          },
        }),
      };
    }
    if (url.endsWith('/session/start') && method === 'POST') {
      if (onStartAttempt) onStartAttempt();
      if (startNetworkError) {
        throw new Error('network timeout');
      }
      if (startConflict) {
        return { ok: false, status: 409, json: async () => ({ detail: CONFLICT_ERROR }), text: async () => JSON.stringify({ detail: CONFLICT_ERROR }) };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { session: { id: startSessionId, user_id: 'guest', subject: 'New', goal_minutes: 60, status: 'active', start_time: new Date().toISOString(), end_time: null } },
        }),
        text: async () => JSON.stringify({ success: true, data: { session: { id: startSessionId } } }),
      };
    }
    if (/\/session\/[^/]+\/end$/.test(url) && method === 'PUT') {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { session: { id: 'session_x', status: 'completed' } } }) };
    }
    if (/\/session\/[^/]+$/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { session: { id: 'session_x', status: 'completed' } } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };
  return { fetchMock, state };
}

function settle(ms = 30) { return new Promise((r) => setTimeout(r, ms)); }

async function bootMonitor({ focusCurrent, startConflict = false, startNetworkError = false, startSessionId, onStartAttempt } = {}) {
  const { chrome, state } = createMockChrome();
  const { fetchMock, state: fetchState } = createMockFetch({
    focusCurrent, startConflict, startNetworkError, startSessionId, onStartAttempt,
  });
  const patched = BACKGROUND_SRC.replace('new WorkSpaceMonitor();', 'globalThis.__monitor = new WorkSpaceMonitor();');
  const context = vm.createContext({
    chrome,
    fetch: fetchMock,
    importScripts: (name) => {
      try {
        vm.runInContext(fs.readFileSync(path.join(EXT_ROOT, name), 'utf8'), context);
      } catch (e) { /* non-fatal in tests (clerk bundle absent) */ }
    },
    console,
    Headers: globalThis.Headers,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController: globalThis.AbortController,
  });
  vm.runInContext(patched, context);
  const monitor = context.__monitor;
  await settle(60);
  return { monitor, state, fetchState };
}

function countCalls(fetchState, predicate) {
  return fetchState.calls.filter(predicate).length;
}

function runtimePersistedWithSession(chromeState, sessionId) {
  return chromeState.sessionSet.some(
    (entry) => entry[ACTIVE_SESSION_RUNTIME_KEY] && entry[ACTIVE_SESSION_RUNTIME_KEY].backendSessionId === sessionId
  );
}

function spyOnEvaluate(monitor) {
  let calls = 0;
  const original = monitor.evaluateExistingTabsAfterActivation.bind(monitor);
  monitor.evaluateExistingTabsAfterActivation = async (id) => { calls += 1; return original(id); };
  return () => calls;
}

test('reconcile: adopts valid backend active session → ACTIVE, enforcement active, runtime persisted', async () => {
  const focusCurrent = adoptedFocusCurrent();
  const { monitor, state } = await bootMonitor({ focusCurrent });

  assert.equal(monitor.lifecycleState, 'ACTIVE', 'monitor should adopt the backend session at boot');
  assert.equal(monitor.sessionActive, true);
  assert.equal(monitor.backendSessionId, ADOPTED_SESSION_ID);
  assert.equal(monitor.study.subject, 'Adopted Study');
  assert.equal(monitor.study.durationMinutes, 45);
  assert.equal(monitor.enforcementActive(), true);
  assert.ok(typeof monitor.study.deadlineMs === 'number', 'deadline restored');

  // The adoption path ran during boot: reconciliation increments the
  // activation id and the enforcement path is active.
  assert.ok(monitor.sessionActivationId >= 1, 'activation id incremented by reconciliation');

  // Runtime persisted so the extension can recover after worker restarts.
  assert.ok(runtimePersistedWithSession(state, ADOPTED_SESSION_ID), 'active session runtime persisted');

  // Idempotent: a repeated reconciliation is a no-op (no re-evaluation of tabs).
  const evaluateCalls = spyOnEvaluate(monitor);
  const activationIdBefore = monitor.sessionActivationId;
  const result = await monitor.reconcileExistingSession();
  assert.equal(result, true);
  assert.equal(evaluateCalls(), 0, 'no re-evaluation for an already-enforced session');
  assert.equal(monitor.sessionActivationId, activationIdBefore);
});

test('reconcile: same-ID + enforced → returns true without state changes', async () => {
  const { monitor } = await bootMonitor({ focusCurrent: adoptedFocusCurrent() });
  await settle(60);
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  const evaluateCalls = spyOnEvaluate(monitor);
  const activationIdBefore = monitor.sessionActivationId;
  const result = await monitor.reconcileExistingSession();
  assert.equal(result, true);
  assert.equal(evaluateCalls(), 0);
  assert.equal(monitor.sessionActivationId, activationIdBefore);
  assert.equal(monitor.sessionActive, true);
});

test('reconcile: backend reports no active session → clears stale local adoption → READY', async () => {
  let focusValue = adoptedFocusCurrent('session_clear_0001', 'Clear Study', 30);
  const { monitor, state } = await bootMonitor({ focusCurrent: () => focusValue });
  await settle(60);
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.sessionActive, true);

  focusValue = { success: true, session_active: false };
  monitor.readiness = { ok: true, checkedAt: Date.now() };
  monitor.lifecycleState = 'READY';
  const result = await monitor.reconcileExistingSession();
  assert.equal(result, false);
  assert.equal(monitor.sessionActive, false);
  assert.equal(monitor.backendSessionId, null);
  assert.equal(monitor.study, null);
  assert.equal(monitor.lifecycleState, 'READY');
  assert.ok(state.sessionRemoved.length >= 1, 'active session runtime cleared');
});

test('reconcile: backend error while session believed active → explicit ERROR', async () => {
  const { monitor, state } = await bootMonitor({ focusCurrent: adoptedFocusCurrent() });
  await settle(60);
  assert.equal(monitor.lifecycleState, 'ACTIVE');

  monitor.fetchBackend = () => ({ ok: false, status: 500, json: async () => ({ detail: 'boom' }) });
  const result = await monitor.reconcileExistingSession();
  assert.equal(result, true, 'session adoption is retained');
  assert.equal(monitor.lifecycleState, 'ERROR');
  assert.ok(/Session recovery failed/.test(monitor.lifecycleMessage || ''));
  assert.ok(state, 'chrome state available');
});

test('startSession: network timeout → reconcile adopts backend session, no duplicate start', async () => {
  let focusValue = { success: true, session_active: false };
  const { monitor, fetchState } = await bootMonitor({
    focusCurrent: () => focusValue,
    startNetworkError: true,
    onStartAttempt: () => {
      // Backend committed the session before the request timed out.
      focusValue = adoptedFocusCurrent('session_timeout_0001', 'Timed Out', 30);
    },
  });
  await settle(60);
  assert.equal(monitor.lifecycleState, 'READY');
  monitor.readiness = { ok: true, checkedAt: Date.now() };
  monitor.lifecycleState = 'READY';

  const result = await monitor.startSession({});
  assert.equal(result.success, true, 'timeout reconciles to the adopted session');
  assert.equal(result.alreadyActive, true);
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.sessionActive, true);
  assert.equal(monitor.backendSessionId, 'session_timeout_0001');
  assert.equal(monitor.study.subject, 'Timed Out');

  const starts = countCalls(fetchState, (c) => c.url.endsWith('/session/start'));
  assert.equal(starts, 1, 'exactly one /session/start attempt (no blind duplicate)');
});

test('startSession: 409 recovery → adopt backend session, no duplicate start', async () => {
  let focusValue = { success: true, session_active: false };
  const { monitor, fetchState } = await bootMonitor({
    focusCurrent: () => focusValue,
    startConflict: true,
    onStartAttempt: () => {
      focusValue = adoptedFocusCurrent('session_recover_0001', 'Recovered Study', 30);
    },
  });
  await settle(60);
  assert.equal(monitor.lifecycleState, 'READY');
  monitor.readiness = { ok: true, checkedAt: Date.now() };
  monitor.lifecycleState = 'READY';

  const result = await monitor.startSession({});
  assert.equal(result.success, true, 'start recovers through backend reconciliation');
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.backendSessionId, 'session_recover_0001', 'adopted backend session id');
  assert.equal(monitor.study.subject, 'Recovered Study');

  const starts = countCalls(fetchState, (c) => c.url.endsWith('/session/start'));
  assert.equal(starts, 1, 'exactly one /session/start attempt (no blind duplicate)');
});

test('startSession: 409 without backend session → error path, no adoption', async () => {
  const { monitor, fetchState } = await bootMonitor({
    focusCurrent: { success: true, session_active: false },
    startConflict: true,
  });
  await settle(60);
  assert.equal(monitor.lifecycleState, 'READY');
  monitor.readiness = { ok: true, checkedAt: Date.now() };
  monitor.lifecycleState = 'READY';

  const result = await monitor.startSession({});
  assert.equal(result.success, false);
  assert.ok(result.error, 'error message surfaced');
  assert.equal(monitor.study, null);
  assert.equal(monitor.sessionActive, false);
  const starts = countCalls(fetchState, (c) => c.url.endsWith('/session/start'));
  assert.equal(starts, 1);
});
