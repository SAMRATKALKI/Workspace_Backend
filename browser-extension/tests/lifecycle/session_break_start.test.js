'use strict';
/**
 * Post-break reminder enforcement (1-minute return-to-study reminder) —
 * Node VM tests against the real `browser-extension/background_simple.js`.
 *
 * Covers:
 *  - Reminder activates after break completion (breakEnforcing exposed via
 *    getPublicState; enforcement-end alarm armed ~1 minute out).
 *  - Reminder expires after exactly 1 minute → READY, enforcement off.
 *  - User starts a study session during the reminder → session starts
 *    immediately (not "alreadyActive"), reminder cancelled, study active.
 *  - Stale/duplicate enforcement-end alarms are no-ops during study.
 *  - Failed session creation during the reminder keeps it running.
 *  - Service-worker restart during enforcement restores state (future →
 *    alarm re-armed; past-due → READY).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');

const BREAK_ENFORCEMENT_END_ALARM_NAME = 'ws-break-enforcement-end';
const BREAK_ENFORCEMENT_KEY = 'workspaceBreakEnforcement';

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
      { id: 'block_r1', subject: 'Gym', scheduled_start: '10:00', scheduled_end: '11:30', duration_minutes: 90, completed: false, break_after_id: 'break_r1' },
    ],
    breaks: [{ id: 'break_r1', entry_type: 'break', duration_minutes: 10 }],
    next_study_block: null,
  },
};

function createMockChrome({ breakEnforcementStub = null } = {}) {
  const state = { alarms: new Map(), alarmListeners: [], notifications: [], localSet: [], localRemoved: [] };
  const chrome = {
    storage: {
      session: { set: async () => {}, get: async () => ({}), remove: async () => {} },
      local: {
        set: async (obj) => { state.localSet.push(obj); },
        get: async () => ({ [BREAK_ENFORCEMENT_KEY]: breakEnforcementStub || null }),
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
    runtime: { onMessage: { addListener: () => {} }, sendMessage: async () => {}, getURL: (p) => `chrome-extension://test/${p}`, lastError: null },
    tabs: { get: async () => ({}), query: async () => [], update: async () => ({}), remove: async () => {}, onUpdated: { addListener: () => {} }, onActivated: { addListener: () => {} }, onCreated: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
    notifications: { create: (id, opts) => { state.notifications.push({ id, ...(opts || {}) }); } },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  };
  return { chrome, state };
}

function createMockFetch({ focusCurrent, timetable, startFails = false } = {}) {
  const fetchState = { calls: [] };
  const getFocus = () => (typeof focusCurrent === 'function' ? focusCurrent() : focusCurrent);
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    if (url.endsWith('/session/focus/current') && method === 'GET') {
      const body = getFocus() || { success: true, session_active: false };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (url.endsWith('/study-plans/timetable')) {
      return timetable
        ? { ok: true, status: 200, json: async () => timetable, text: async () => JSON.stringify(timetable) }
        : { ok: false, status: 500, json: async () => ({ detail: 'boom' }) };
    }
    if (url.endsWith('/analyze/youtube')) {
      const body = { success: true, classification: 'EDUCATION_WORK', video_id: 'dMG_ROukJ0w' };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    if (url.endsWith('/session/start') && method === 'POST') {
      if (startFails) {
        const body = { detail: 'session start failed' };
        return { ok: false, status: 500, json: async () => body, text: async () => JSON.stringify(body) };
      }
      const body = { success: true, data: { session: { id: 'session_study_start_0001', user_id: 'guest', subject: 'Gym', goal_minutes: 60, status: 'active', start_time: new Date().toISOString(), timetable_entry_id: 'block_r1' } } };
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    }
    const body = { success: true };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
  };
  return { fetchMock, state: fetchState };
}

function settle(ms = 40) { return new Promise((r) => setTimeout(r, ms)); }

async function bootMonitor({ focusCurrent, timetable, startFails = false, breakEnforcementStub = null } = {}) {
  const { chrome, state } = createMockChrome({ breakEnforcementStub });
  const { fetchMock } = createMockFetch({ focusCurrent, timetable, startFails });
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
  for (const fn of state.alarmListeners) fn({ name, scheduledTime: state.alarms.get(name) });
}

/**
 * Boot the monitor in BREAK_ACTIVE → then fire ws-break-end → REMINDER
 * ENFORCEMENT (1 minute). Returns the monitor + chrome state; setFocus()
 * updates the focus/current mock so callers can simulate the backend state.
 */
async function bootInReminder(options = {}) {
  let focusValue = activeFocusCurrent('session_reminder_0001', 'Gym', 30, 'block_r1');
  const { monitor, state } = await bootMonitor({
    focusCurrent: () => focusValue,
    timetable: BREAK_TIMETABLE,
    ...options,
  });
  assert.equal(monitor.lifecycleState, 'ACTIVE', 'study session active after boot');
  // Study completes into BREAK_ACTIVE (timetable has a break).
  fireAlarm(state, 'ws-session-complete');
  await settle(100);
  assert.equal(monitor.lifecycleState, 'BREAK_ACTIVE', 'study completion enters BREAK_ACTIVE');
  // Break ends → reminder enforcement (1 minute).
  fireAlarm(state, 'ws-break-end');
  await settle(100);
  assert.equal(monitor.lifecycleState, 'ACTIVE', 'reminder enforcement activates after break');
  assert.equal(monitor.breakEnforcing, true, 'breakEnforcing is set during the reminder');
  return { monitor, state, setFocus: (v) => { focusValue = v; } };
}

test('reminder: activates after break completion; breakEnforcing exposed via public state; enforcement-end alarm armed ~1 minute', async () => {
  const { monitor, state } = await bootInReminder();

  assert.equal(monitor.sessionActive, true, 'enforcement sessionActive set during reminder');
  const publicState = monitor.getPublicState();
  assert.equal(publicState.session.breakEnforcing, true);
  const enforcementEndAt = state.alarms.get(BREAK_ENFORCEMENT_END_ALARM_NAME);
  assert.ok(typeof enforcementEndAt === 'number' && Math.abs(enforcementEndAt - (Date.now() + 60_000)) < 5_000, 'enforcement-end alarm armed (~1 minute)');
});

test('reminder: expires after exactly 1 minute → READY, enforcement off, breakEnforcing cleared', async () => {
  const { monitor, state } = await bootInReminder();
  assert.equal(monitor.breakEnforcing, true);

  fireAlarm(state, BREAK_ENFORCEMENT_END_ALARM_NAME);
  await settle(80);

  assert.equal(monitor.breakEnforcing, false);
  assert.equal(monitor.sessionActive, false, 'enforcement deactivated after 1 minute');
  assert.equal(monitor.lifecycleState, 'READY', 'returns to READY (existing lifecycle)');
  assert.ok(!state.alarms.has(BREAK_ENFORCEMENT_END_ALARM_NAME), 'enforcement-end alarm consumed');
  // A second/duplicate fire is a no-op.
  fireAlarm(state, BREAK_ENFORCEMENT_END_ALARM_NAME);
  await settle(30);
  assert.equal(monitor.lifecycleState, 'READY');
});

test('reminder: user starts study during enforcement → study starts immediately (not alreadyActive)', async () => {
  const { monitor, state, setFocus } = await bootInReminder();
  assert.equal(monitor.breakEnforcing, true);
  setFocus({ success: true, session_active: false });

  const result = await monitor.startSession();
  await settle(120);

  assert.equal(result.success, true);
  assert.notEqual(result.alreadyActive, true, 'start is not a no-op while only the reminder is active');
  assert.equal(monitor.breakEnforcing, false, 'reminder cancelled once study session created');
  assert.equal(monitor.sessionActive, true, 'study session active');
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.ok(monitor.study, 'study metadata set');
  assert.ok(state.alarms.get('ws-session-complete'), 'study completion scheduled again');
  assert.ok(!state.alarms.has(BREAK_ENFORCEMENT_END_ALARM_NAME), 'enforcement-end alarm cleared');
});

test('reminder: stale/duplicate enforcement-end alarm cannot deactivate a newly started study session', async () => {
  const { monitor, state, setFocus } = await bootInReminder();
  setFocus({ success: true, session_active: false });
  await monitor.startSession();
  await settle(80);
  assert.equal(monitor.sessionActive, true);

  // A stale/duplicate enforcement-end alarm fires during the study session.
  fireAlarm(state, BREAK_ENFORCEMENT_END_ALARM_NAME);
  await settle(80);
  assert.equal(monitor.sessionActive, true, 'study enforcement still active');
  assert.equal(monitor.lifecycleState, 'ACTIVE');
});

test('reminder: failed session creation during enforcement keeps the reminder running', async () => {
  let focusValue = activeFocusCurrent('session_reminder_0001', 'Gym', 30, 'block_r1');
  const { monitor, state } = await bootMonitor({
    focusCurrent: () => focusValue,
    timetable: BREAK_TIMETABLE,
    startFails: true,
  });
  // Study completes into BREAK_ACTIVE, break ends → reminder enforcement.
  fireAlarm(state, 'ws-session-complete');
  await settle(100);
  assert.equal(monitor.lifecycleState, 'BREAK_ACTIVE');
  fireAlarm(state, 'ws-break-end');
  await settle(100);
  assert.equal(monitor.breakEnforcing, true);
  focusValue = { success: true, session_active: false };

  const result = await monitor.startSession();
  await settle(80);

  assert.equal(result.success, false, 'creation fails');
  assert.equal(monitor.breakEnforcing, true, 'reminder still active after failed creation');
  assert.equal(monitor.sessionActive, true, 'reminder enforcement stays on');
  assert.ok(state.alarms.has(BREAK_ENFORCEMENT_END_ALARM_NAME), 'enforcement-end alarm still armed');
});

test('reminder: SW restart during enforcement restores state (breakEnforcing + alarm re-armed)', async () => {
  const enforcementStub = { active: true, endMs: Date.now() + 120_000, breakEnforcing: true };
  const { monitor, state } = await bootMonitor({
    focusCurrent: { success: true, session_active: false },
    breakEnforcementStub: enforcementStub,
  });
  await settle(80);

  assert.equal(monitor.sessionActive, true);
  assert.equal(monitor.lifecycleState, 'ACTIVE');
  assert.equal(monitor.breakEnforcing, true, 'breakEnforcing restored after restart');
  const alarmWhen = state.alarms.get(BREAK_ENFORCEMENT_END_ALARM_NAME);
  assert.ok(typeof alarmWhen === 'number', 'enforcement-end alarm re-armed after restart');
  assert.ok(Math.abs(alarmWhen - enforcementStub.endMs) < 1000);
});

test('reminder: expired (past-due) enforcement after SW restart → READY', async () => {
  const { monitor } = await bootMonitor({
    focusCurrent: { success: true, session_active: false },
    breakEnforcementStub: { active: true, endMs: Date.now() - 30_000, breakEnforcing: true },
  });
  await settle(100);
  assert.equal(monitor.lifecycleState, 'READY', 'expired reminder enforcement ends to READY');
  assert.equal(monitor.sessionActive, false);
});
