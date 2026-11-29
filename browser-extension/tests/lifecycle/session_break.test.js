'use strict';
/**
 * Break time (post study-session completion) — Node VM tests against the
 * real `browser-extension/background_simple.js`.
 *
 * Covers:
 *  - Break starts only after successful session completion (BREAK_ACTIVE).
 *  - Popup state exposes the break countdown (session.break).
 *  - Break countdown survives popup close/reopen and service-worker
 *    restarts (persisted break runtime + alarm re-armed).
 *  - Break expiry: notification "Break has ended. Back to study!" + existing
 *    enforcement for exactly 1 minute; no backend study session created.
 *  - Duplicate break-end alarms → exactly one enforcement activation + one
 *    notification.
 *  - Enforcement end after 1 minute → READY.
 *  - User stop during break → break cleared, READY.
 *  - User start during break → break cancelled, study session starts.
 *  - SW restart during break, overdue → catch-up triggers enforcement.
 *  - SW restart during break, future → break restored + alarm re-armed.
 *  - No valid break → study completion goes straight to READY (unchanged).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');

const ACTIVE_SESSION_RUNTIME_KEY = 'workspaceActiveSessionRuntime';
const BREAK_STATE_KEY = 'workspaceBreakState';
const BREAK_ENFORCEMENT_KEY = 'workspaceBreakEnforcement';
const BREAK_END_ALARM_NAME = 'ws-break-end';
const BREAK_ENFORCEMENT_END_ALARM_NAME = 'ws-break-enforcement-end';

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

const BREAK_TIMETABLE = {
  success: true,
  data: {
    study_blocks: [
      { id: 'block_break_1', subject: 'Calculus', scheduled_start: '10:00', scheduled_end: '11:30', duration_minutes: 90, completed: false, break_after_id: 'break_1' },
    ],
    breaks: [{ id: 'break_1', entry_type: 'break', duration_minutes: 20 }],
    next_study_block: null,
  },
};

function createMockChrome({ sessionRuntimeStub = null, breakStateStub = null, breakEnforcementStub = null } = {}) {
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
        get: async () => ({
          [BREAK_STATE_KEY]: breakStateStub || null,
          [BREAK_ENFORCEMENT_KEY]: breakEnforcementStub || null,
        }),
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
  const fetchState = state || { calls: [], sessionEnds: [] };
  fetchState.sessionEnds = fetchState.sessionEnds || [];
  const getFocus = () => (typeof focusCurrent === 'function' ? focusCurrent() : focusCurrent);
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    if (url.endsWith('/session/focus/current') && method === 'GET') {
      const body = getFocus() || { success: true, session_active: false };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (url.endsWith('/study-plans/timetable')) {
      if (!timetable) return { ok: false, status: 500, json: async () => ({ detail: 'boom' }) };
      return { ok: true, status: 200, json: async () => timetable, text: async () => JSON.stringify(timetable) };
    }
    if (url.endsWith('/analyze/youtube')) {
      const body = { success: true, classification: 'EDUCATION_WORK', video_id: 'dMG_ROukJ0w' };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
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

async function bootMonitor({ focusCurrent, timetable, endFails = false, sessionRuntimeStub = null, breakStateStub = null, breakEnforcementStub = null } = {}) {
  const { chrome, state } = createMockChrome({ sessionRuntimeStub, breakStateStub, breakEnforcementStub });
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

function fireAlarm(state, name) {
  for (const fn of state.alarmListeners) {
    fn({ name, scheduledTime: state.alarms.get(name) });
  }
}

async function bootWithBreak(options = {}) {
  // Boot, complete the study session via the normal completion path, and
  // return the monitor in BREAK_ACTIVE.
  const { monitor, state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_break_0001', 'Calculus', 30, 'block_break_1'),
    timetable: BREAK_TIMETABLE,
    ...options,
  });
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  fireAlarm(state, 'ws-session-complete');
  await settle(100);
  assert.equal(monitor.lifecycleState, 'BREAK_ACTIVE', 'break starts after successful study completion');
  return { monitor, state };
}

test('break: starts after successful completion with timetable break; BREAK_ACTIVE + break state persisted + break alarm armed', async () => {
  const { monitor, state } = await bootWithBreak();

  assert.equal(monitor.breakActive, true);
  assert.equal(monitor.breakDurationMs, 20 * 60000, 'actual timetable break duration used');
  assert.ok(typeof monitor.breakStartMs === 'number' && monitor.breakStartMs > 0);
  assert.ok(typeof monitor.breakDeadlineMs === 'number' && monitor.breakDeadlineMs > Date.now());
  assert.ok(state.alarms.get(BREAK_END_ALARM_NAME), 'break-end alarm armed');
  const publicBreak = monitor.getPublicState().session.break;
  assert.equal(publicBreak.durationMs, 20 * 60000);
  assert.equal(publicBreak.deadlineMs, monitor.breakDeadlineMs);
  // Popup still shows the completed study session as inactive; enforcement off.
  assert.equal(monitor.sessionActive, false);
  assert.equal(state.runtimeLive, false, 'study session runtime cleared');
  // Exactly one completion (no duplicate) — only study completion fired.
  assert.equal(state.sessionEnds.length, 1);
});

test('break: countdown survives popup close/reopen — restored from persisted runtime + alarm re-armed', async () => {
  const breakStub = {
    active: true,
    startMs: Date.now() - 5_000,
    durationMs: 20 * 60000,
    deadlineMs: Date.now() + 15 * 60_000, // future — still running
  };
  const { monitor, state } = await bootMonitor({
    focusCurrent: { success: true, session_active: false },
    breakStateStub: breakStub,
  });
  await settle(80);

  assert.equal(monitor.breakActive, true, 'break restored on worker restart');
  assert.equal(monitor.breakDeadlineMs, breakStub.deadlineMs);
  assert.ok(state.alarms.get(BREAK_END_ALARM_NAME), 'break-end alarm re-armed after restart');
  assert.ok(Math.abs(state.alarms.get(BREAK_END_ALARM_NAME) - breakStub.deadlineMs) < 1000);
  // No completion or enforcement while the break is still running.
  assert.equal(state.sessionEnds.length, 0);
  assert.equal(monitor.sessionActive, false);
});

test('break: expiry → notification "Break has ended. Back to study!" + enforcement for exactly 1 minute (no backend session)', async () => {
  const { monitor, state } = await bootWithBreak();
  const endsBeforeBreak = state.sessionEnds.length;
  assert.ok(endsBeforeBreak >= 1, 'study completion ended the backend session');

  fireAlarm(state, BREAK_END_ALARM_NAME);
  await settle(100);

  // Notification
  const breakEndNotifications = state.notifications.filter((n) => n.message === 'Break has ended. Back to study!');
  assert.equal(breakEndNotifications.length, 1);

  // Enforcement activated for exactly 1 minute via the existing mechanism.
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.sessionActive, true, 'enforcement activated after break end');
  const enforcementEndAt = state.alarms.get(BREAK_ENFORCEMENT_END_ALARM_NAME);
  assert.ok(typeof enforcementEndAt === 'number', 'enforcement-end alarm armed');
  assert.ok(Math.abs(enforcementEndAt - (Date.now() + 60_000)) < 5_000, 'enforcement lasts exactly 1 minute');

  // Break cleared; no NEW backend study session is created or ended during
  // break enforcement.
  assert.equal(monitor.breakActive, false);
  assert.equal(state.sessionEnds.length, endsBeforeBreak, 'no backend study session during break enforcement');
  assert.equal(state.localRemoved.some((keys) => keys.includes(BREAK_STATE_KEY)), true, 'break runtime cleared');
});

test('break: duplicate break-end alarms → exactly one notification + one enforcement activation', async () => {
  const { state } = await bootWithBreak();
  const endsBeforeBreak = state.sessionEnds.length;

  fireAlarm(state, BREAK_END_ALARM_NAME);
  fireAlarm(state, BREAK_END_ALARM_NAME);
  fireAlarm(state, BREAK_END_ALARM_NAME);
  await settle(120);

  const breakEndNotifications = state.notifications.filter((n) => n.message === 'Break has ended. Back to study!');
  assert.equal(breakEndNotifications.length, 1, 'exactly one break-end notification');
  assert.equal(state.sessionEnds.length, endsBeforeBreak, 'no duplicate session operations during break-end');
});

test('break: enforcement end → READY', async () => {
  const { monitor, state } = await bootWithBreak();
  fireAlarm(state, BREAK_END_ALARM_NAME);
  await settle(100);
  assert.equal(monitor.lifecycleState, 'ACTIVE');

  fireAlarm(state, BREAK_ENFORCEMENT_END_ALARM_NAME);
  await settle(80);

  assert.equal(monitor.lifecycleState, 'READY', 'returns to existing lifecycle (READY)');
  assert.equal(monitor.sessionActive, false, 'enforcement deactivated after 1 minute');
  assert.equal(state.alarms.has(BREAK_ENFORCEMENT_END_ALARM_NAME), false, 'enforcement-end alarm consumed');
});

test('break: user stop during break → break cleared, READY', async () => {
  const { monitor, state } = await bootWithBreak();
  assert.equal(monitor.breakActive, true);

  await monitor.stopSession();
  await settle(40);

  assert.equal(monitor.breakActive, false);
  assert.ok(!state.alarms.has(BREAK_END_ALARM_NAME));
  assert.ok(!state.alarms.has(BREAK_ENFORCEMENT_END_ALARM_NAME));
});

test('break: user start during break → break cancelled, study session starts', async () => {
  const { monitor, state } = await bootWithBreak();
  assert.equal(monitor.breakActive, true);
  const endsBeforeStart = state.sessionEnds.length;

  const result = await monitor.startSession();
  await settle(120);

  assert.equal(monitor.breakActive, false, 'break cancelled by user start');
  assert.equal(monitor.sessionActive, true, 'study session started');
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.ok(monitor.study, 'study metadata restored');
  assert.equal(state.sessionEnds.length, endsBeforeStart, 'no additional backend session ops during user-start');
});

test('break: SW restart during break with overdue deadline → catch-up triggers enforcement', async () => {
  const deadlineMs = Date.now() - 30_000; // due 30s ago while worker was down
  const { state } = await bootMonitor({
    focusCurrent: { success: true, session_active: false },
    breakStateStub: { active: true, startMs: Date.now() - 21 * 60_000, durationMs: 20 * 60000, deadlineMs },
  });
  await settle(120);

  // Catch-up completed the break → enforcement activated (1 minute).
  assert.ok(state.alarms.has(BREAK_ENFORCEMENT_END_ALARM_NAME), 'enforcement-end alarm armed after catch-up');
});

test('break: SW restart during break with future deadline → break restored + alarm re-armed', async () => {
  const deadlineMs = Date.now() + 60_000;
  const { monitor, state } = await bootMonitor({
    focusCurrent: { success: true, session_active: false },
    breakStateStub: { active: true, startMs: Date.now() - 5_000, durationMs: 20 * 60000, deadlineMs },
  });
  await settle(80);

  assert.equal(monitor.breakActive, true);
  assert.equal(monitor.breakDeadlineMs, deadlineMs);
  assert.ok(state.alarms.has(BREAK_END_ALARM_NAME), 'break-end alarm re-armed');
  assert.equal(state.sessionEnds.length, 0, 'break still running');
});

test('break: no valid break → study completion goes straight to READY', async () => {
  const { monitor, state } = await bootMonitor({
    focusCurrent: activeFocusCurrent('session_break_0099', 'Gym', 30, 'block_break_99'),
    timetable: { success: true, data: { study_blocks: [], breaks: [], next_study_block: null } },
  });
  fireAlarm(state, 'ws-session-complete');
  await settle(100);

  assert.equal(monitor.lifecycleState, 'READY');
  assert.equal(monitor.breakActive, false);
  assert.equal(state.notifications.some((n) => n.message.includes('Great job!')), true, 'completion notification shown');
  assert.equal(state.alarms.has(BREAK_END_ALARM_NAME), false);
});
