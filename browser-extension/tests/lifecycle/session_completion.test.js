'use strict';
/**
 * Automatic session completion & timetable-based break notification —
 * Node VM tests against the real `browser-extension/background_simple.js`
 * (scheduleSessionCompletion, triggerSessionCompletion,
 * completeSessionAfterCompletion, showCompletionNotification).
 *
 * Covers:
 *  - Completion scheduled when a session activates (chrome.alarms at
 *    countdown-zero).
 *  - Firing the alarm completes the backend session exactly once: runtime
 *    cleared, enforcement deactivated, READY, notification shows the actual
 *    timetable break duration.
 *  - Duplicate alarm fires are ignored (exactly once).
 *  - Backend completion failure while the session is still active → retry
 *    scheduled, no local completion, session stays ACTIVE.
 *  - Backend already completed (focus/current none) → local clear + READY.
 *  - No valid break in the timetable → generic message without inventing a
 *    duration.
 *  - Timetable without the block id → next scheduled break fallback.
 *  - Timetable retrieval failure → completion still happens (generic).
 *  - Service-worker restart with a pending completion → alarm re-armed
 *    (future) or catch-up triggers (past).
 *  - User stop cancels the scheduled completion.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');

// Mirrors the source constant browser-extension/background_simple.js
// (SESSION_COMPLETION_ALARM_NAME).
const SESSION_COMPLETION_ALARM_NAME = 'ws-session-complete';
const ACTIVE_SESSION_RUNTIME_KEY = 'workspaceActiveSessionRuntime';

function activeFocusCurrent(id, subject, goalMinutes, entryId) {
  return {
    success: true,
    session_active: true,
    session_start: new Date(Date.now() - 10_000).toISOString(),
    session_id: id,
    subject,
    duration_minutes: goalMinutes,
    timetable_entry_id: entryId || null,
    elapsed_minutes: 0,
    target_minutes: goalMinutes,
    distractions_blocked: 0,
    productivity_score: 0.0,
  };
}

function createMockChrome({ sessionRuntimeStub = null } = {}) {
  const state = {
    alarms: new Map(),
    alarmListeners: [],
    notifications: [],
    sessionEnds: [],
    sessionSet: [],
    sessionRemoved: [],
    localSet: [],
    localRemoved: [],
    runtimeSends: [],
    runtimeLive: false,
  };
  const listeners = { onMessage: [], onUpdated: [], onActivated: [], onCreated: [], onRemoved: [] };
  const chrome = {
    storage: {
      session: {
        set: async (obj) => {
          state.sessionSet.push(obj);
          if (obj && obj[ACTIVE_SESSION_RUNTIME_KEY]) state.runtimeLive = true;
        },
        get: async () => (sessionRuntimeStub ? { [ACTIVE_SESSION_RUNTIME_KEY]: sessionRuntimeStub } : {}),
        remove: async (keys) => {
          state.sessionRemoved.push(keys);
          if (keys && keys.includes(ACTIVE_SESSION_RUNTIME_KEY)) state.runtimeLive = false;
        },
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
      clear: (name) => { state.alarms.delete(name); },
      getAll: async () => [],
      clearAll: async () => {},
    },
    runtime: {
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      sendMessage: async (msg) => { state.runtimeSends.push(msg); },
      getURL: (p) => `chrome-extension://test/${p}`,
      lastError: null,
    },
    tabs: {
      get: async (id) => ({ id, url: 'https://example.com/' }),
      query: async () => [],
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

function createMockFetch({ focusCurrent, timetable, endFails = false, state } = {}) {
  const fetchState = state || { calls: [] };
  const getFocus = () => (typeof focusCurrent === 'function' ? focusCurrent() : focusCurrent);
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    fetchState.calls = fetchState.calls || [];
    fetchState.calls.push({ url, method, body: init.body });
    if (url.endsWith('/session/focus/current') && method === 'GET') {
      const body = getFocus() || { success: true, session_active: false };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (url.endsWith('/study-plans/timetable')) {
      if (!timetable) {
        return { ok: false, status: 500, json: async () => ({ detail: 'boom' }) };
      }
      return { ok: true, status: 200, json: async () => timetable, text: async () => JSON.stringify(timetable) };
    }
    if (url.endsWith('/session/start') && method === 'POST') {
      const body = { success: true, data: { session: { id: 'session_new00000000000000000000001', user_id: 'guest', subject: 'New', goal_minutes: 60, status: 'active', start_time: new Date().toISOString(), timetable_entry_id: null } } };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (/\/session\/[^/]+\/end$/.test(url) && method === 'PUT') {
      fetchState.sessionEnds.push(url);
      if (endFails) {
        const body = { detail: 'boom' };
        return { ok: false, status: 500, json: async () => body, text: async () => JSON.stringify(body) };
      }
      const body = { success: true, data: { session: { id: 'session_done', status: 'completed' } } };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (/\/session\/[^/]+$/.test(url)) {
      const body = { success: true, data: { session: { id: 'session_x', status: 'completed' } } };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    const body = { success: true };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { fetchMock, state: fetchState };
}

function settle(ms = 40) { return new Promise((r) => setTimeout(r, ms)); }

async function bootMonitor({ focusCurrent, timetable, endFails = false, sessionRuntimeStub = null } = {}) {
  const { chrome, state } = createMockChrome({ sessionRuntimeStub });
  const { fetchMock } = createMockFetch({ focusCurrent, timetable, endFails, state });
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
  return { monitor, state };
}

function fireCompletionAlarm(state) {
  for (const fn of state.alarmListeners) {
    fn({ name: SESSION_COMPLETION_ALARM_NAME, scheduledTime: state.alarms.get(SESSION_COMPLETION_ALARM_NAME) });
  }
}

test('completion: alarm armed at countdown-zero; firing completes session, clears runtime, deactivates enforcement, notifies with actual timetable break duration', async () => {
  const timetable = {
    success: true,
    data: {
      study_blocks: [
        { id: 'block_physics_1', subject: 'Physics', scheduled_start: '10:00', scheduled_end: '11:00', duration_minutes: 60, completed: false, break_after_id: 'break_1' },
      ],
      breaks: [{ id: 'break_1', entry_type: 'break', duration_minutes: 25 }],
      next_study_block: null,
    },
  };
  const { monitor, state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_completion_0001', 'Physics', 30, 'block_physics_1'),
    timetable,
  });

  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.sessionActive, true);
  assert.equal(typeof monitor.sessionCompleteScheduledAt, 'number', 'completion scheduled when session activates');
  assert.ok(state.alarms.get(SESSION_COMPLETION_ALARM_NAME), 'durable chrome.alarms entry armed');
  assert.ok(state.alarms.get(SESSION_COMPLETION_ALARM_NAME) > Date.now(), 'alarm is in the future');
  assert.ok(
    monitor.sessionCompleteScheduledAt >= Date.now() + 25 * 60 * 1000 - 5 * 60 * 1000 &&
    monitor.sessionCompleteScheduledAt <= Date.now() + 30 * 60 * 1000,
    `due time ≈ start + duration (${monitor.sessionCompleteScheduledAt})`
  );

  fireCompletionAlarm(state);
  await settle(80);

  assert.equal(state.sessionEnds.length, 1, `exactly one completion request (${state.sessionEnds.length})`);
  assert.equal(monitor.sessionActive, false, 'enforcement deactivated after completion');
  assert.equal(monitor.lifecycleState, 'READY', 'transitions to READY');
  assert.equal(monitor.sessionCompleteRequested, true, 'exactly-once guard set');
  assert.equal(monitor.sessionCompleteScheduledAt, null);
  assert.ok(
    state.sessionRemoved.some((keys) => Array.isArray(keys) && keys.includes(ACTIVE_SESSION_RUNTIME_KEY)),
    'active session runtime cleared'
  );

  assert.equal(state.notifications.length, 1, 'one completion notification');
  const message = state.notifications[0].message;
  assert.ok(message.includes('Physics'), `notification names the completed subject: ${message}`);
  assert.ok(message.includes('25-minute'), `notification shows the ACTUAL timetable break duration: ${message}`);
  assert.equal(state.notifications[0].title, 'Study session complete');
  assert.equal(state.runtimeLive, false, 'active session runtime cleared');
});

test('completion: duplicate alarm fires are ignored (exactly once)', async () => {
  const { monitor, state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_completion_0002', 'Chemistry', 15, 'block_chem_2'),
    timetable: { success: true, data: { study_blocks: [], breaks: [{ id: 'break_c', entry_type: 'break', duration_minutes: 10 }], next_study_block: null } },
  });
  assert.equal(state.sessionEnds.length, 0);
  fireCompletionAlarm(state);
  fireCompletionAlarm(state);
  fireCompletionAlarm(state);
  await settle(80);
  assert.equal(state.sessionEnds.length, 1, 'completion triggered exactly once despite duplicate alarm fires');
});

test('completion: backend failure while session still active → retry scheduled, session stays ACTIVE, no local completion', async () => {
  let focusValue = activeFocusCurrent('session_completion_0003', 'Math', 20, 'block_math_3');
  const { monitor, state } = await bootMonitor({
    focusCurrent: () => focusValue,
    timetable: { success: true, data: { study_blocks: [], breaks: [{ id: 'break_m', entry_type: 'break', duration_minutes: 10 }], next_study_block: null } },
    endFails: true,
  });
  fireCompletionAlarm(state);
  await settle(80);

  assert.equal(state.sessionEnds.length, 1, 'one completion attempt made');
  assert.equal(monitor.sessionActive, true, 'session remains active (backend unverified as completed)');
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.sessionCompleteRequested, false, 'completion re-armed for retry');
  assert.ok(typeof monitor.sessionCompleteScheduledAt === 'number', 'retry alarm scheduled');
  assert.ok(state.alarms.has(SESSION_COMPLETION_ALARM_NAME), 'retry alarm exists');
  // Session runtime must NOT be cleared while the backend session is active.
  assert.equal(state.runtimeLive, true, 'runtime not cleared while backend session is still active');
});

test('completion: backend already completed (focus/current none) → clear + READY + notification', async () => {
  let focusValue = activeFocusCurrent('session_completion_0004', 'History', 45, 'block_hist_4');
  const { monitor, state } = await bootMonitor({
    focusCurrent: () => focusValue,
    timetable: { success: true, data: { study_blocks: [], breaks: [{ id: 'break_h', entry_type: 'break', duration_minutes: 30 }], next_study_block: null } },
    endFails: true,
  });
  // Backend reports the session completed while our completion request fails.
  focusValue = { success: true, session_active: false };
  fireCompletionAlarm(state);
  await settle(80);

  assert.equal(state.sessionEnds.length, 1);
  assert.equal(monitor.sessionActive, false);
  assert.equal(monitor.lifecycleState, 'READY');
  assert.equal(state.runtimeLive, false, 'active session runtime cleared');
  assert.equal(state.notifications.length, 1, 'completion notification still shown');
  assert.ok(state.notifications[0].message.includes('30-minute'), state.notifications[0].message);
});

test('completion: no valid break in timetable → generic message without inventing a duration', async () => {
  const { state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_completion_0005', 'Reading', 30, 'block_reading_5'),
    timetable: { success: true, data: { study_blocks: [{ id: 'block_reading_5', subject: 'Reading', scheduled_start: '10:00', scheduled_end: '10:30', duration_minutes: 30, completed: false, break_after_id: null }], breaks: [], next_study_block: null } },
  });
  fireCompletionAlarm(state);
  await settle(80);

  assert.equal(state.sessionEnds.length, 1);
  assert.equal(state.notifications.length, 1);
  const message = state.notifications[0].message;
  assert.ok(message.includes('Great job!'), message);
  assert.ok(message.includes('Reading'), message);
  assert.ok(message.includes('Enjoy your break!'), `generic message: ${message}`);
  assert.ok(!message.includes('minute'), `no invented duration: ${message}`);
});

test('completion: timetable without the completed block id → next scheduled break used', async () => {
  const { state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_completion_0006', 'Art', 30, 'block_missing_id'),
    timetable: { success: true, data: { study_blocks: [{ id: 'block_other_6', subject: 'Art', scheduled_start: '10:00', scheduled_end: '10:30', duration_minutes: 30, completed: false, break_after_id: null }], breaks: [{ id: 'break_a6', entry_type: 'break', duration_minutes: 20 }], next_study_block: null } },
  });
  fireCompletionAlarm(state);
  await settle(80);

  assert.equal(state.sessionEnds.length, 1);
  const message = state.notifications[0].message;
  assert.ok(message.includes('20-minute'), `next scheduled break duration used: ${message}`);
});

test('completion: timetable retrieval failure → completion still happens (generic message)', async () => {
  const { monitor, state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_completion_0007', 'Geography', 20, 'block_geo_7'),
    timetable: null, // /study-plans/timetable → 500
  });
  fireCompletionAlarm(state);
  await settle(80);

  assert.equal(state.sessionEnds.length, 1, 'completion proceeds despite timetable failure');
  assert.equal(monitor.sessionActive, false);
  assert.equal(state.notifications.length, 1);
  const message = state.notifications[0].message;
  assert.ok(message.includes('Great job!'), message);
  assert.ok(!message.includes('minute'), `no invented duration: ${message}`);
});

test('completion: SW restart with pending completion (future due) → alarm re-armed, no completion yet', async () => {
  const runtimeStub = {
    sessionActive: true,
    backendSessionId: 'session_restart_0001',
    startTime: Date.now() + 10_000,
    blockedCount: 0,
    lifecycleState: 'ACTIVE',
    study: { entryId: 'block_r1', subject: 'Restart Study', durationMinutes: 30, deadlineMs: Date.now() + 30 * 60_000 },
    completionScheduledAt: Date.now() + 60_000,
  };
  const { state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_restart_0001', 'Restart Study', 30, 'block_r1'),
    sessionRuntimeStub: runtimeStub,
  });
  await settle(80);

  assert.equal(state.sessionEnds.length, 0, 'no completion while due time is in the future');
  assert.ok(state.alarms.has(SESSION_COMPLETION_ALARM_NAME), 'alarm re-armed after SW restart');
  assert.ok(Math.abs(state.alarms.get(SESSION_COMPLETION_ALARM_NAME) - runtimeStub.completionScheduledAt) < 1000);
});

test('completion: SW restart with overdue completion → catch-up triggers completion', async () => {
  const startMs = Date.now() - 30 * 60_000 - 30_000; // startTime + 30m ≈ now - 30s (past due)
  const runtimeStub = {
    sessionActive: true,
    backendSessionId: 'session_restart_0002',
    startTime: startMs,
    blockedCount: 0,
    lifecycleState: 'ACTIVE',
    study: { entryId: 'block_r2', subject: 'Restart Study 2', durationMinutes: 30, deadlineMs: startMs + 30 * 60_000 },
    completionScheduledAt: Date.now() - 30_000,
  };
  const focusCurrent = activeFocusCurrent('session_restart_0002', 'Restart Study 2', 30, 'block_r2');
  focusCurrent.session_start = new Date(startMs).toISOString(); // consistent with the restored runtime
  const { state } = await bootMonitor({
    focusCurrent,
    sessionRuntimeStub: runtimeStub,
  });
  await settle(100);

  assert.equal(state.sessionEnds.length, 1, 'catch-up triggers completion when due time was past');
});

test('completion: user stop cancels the scheduled completion', async () => {
  const { monitor, state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_completion_0008', 'Writing', 15, 'block_writing_8'),
    timetable: { success: true, data: { study_blocks: [], breaks: [{ id: 'break_w', entry_type: 'break', duration_minutes: 10 }], next_study_block: null } },
  });
  await monitor.stopSession();
  await settle(40);
  assert.equal(state.sessionEnds.length, 1, 'user stop completes the session (existing behavior)');
  assert.ok(!state.alarms.has(SESSION_COMPLETION_ALARM_NAME), 'no pending completion alarm after stop');
  assert.equal(monitor.sessionCompleteRequested, true);
  assert.equal(monitor.sessionCompleteScheduledAt, null);
});
