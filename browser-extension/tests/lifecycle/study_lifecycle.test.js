'use strict';
/**
 * Integrated Study Session Lifecycle (Phase D) — Node VM tests against the
 * real production `browser-extension/background_simple.js`.
 *
 * Lifecycle covered (READY → SESSION_SELECTION → STUDY_ACTIVE → STUDY_COMPLETED
 * → BREAK_ACTIVE → TRANSITION_ACTIVE → READY):
 *  - study start from selector (backend session association, alarm scheduling)
 *  - duplicate-start rejection
 *  - alarm-driven study completion (idempotent; backend PUT /session/{id}/end)
 *  - break start (timetable break resolution, free browsing, focus OFF)
 *  - transition start (break-over + transition-reminder notifications, redirect)
 *  - transition expiry (READY, no auto-start)
 *  - missing-break and missing-next handling
 *  - completion retry on backend failure
 *  - persistent runtime restore after service-worker restart
 *  - message channel: open_session_selector, start_study_session, get_status
 *
 * Production code is not reimplemented: the VM context loads the actual
 * `WorkSpaceMonitor` (same pattern as layer1_harness).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');

const SESSION_ID = 'session_deadbeef0011223344556677889900';

function createMockChrome({ sessionRuntime = null, tabUrl = 'https://example.com/' } = {}) {
  const state = {
    alarms: new Map(),
    alarmListeners: [],
    notifications: [],
    tabsUpdateCalls: [],
    sessionSet: [],
    localSet: [],
    runtimeSends: [],
  };
  const listeners = { onMessage: [], onUpdated: [], onActivated: [], onCreated: [], onRemoved: [] };
  const chrome = {
    storage: {
      session: {
        set: async (obj) => { state.sessionSet.push(obj); },
        get: async () => (sessionRuntime ? { workspaceActiveSessionRuntime: sessionRuntime } : {}),
        remove: async () => {},
      },
      local: {
        set: async (obj) => { state.localSet.push(obj); },
        get: async () => ({}),
        remove: async () => {},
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
      get: async (id) => ({ id, url: tabUrl }),
      query: async () => [],
      update: async (id, props) => { state.tabsUpdateCalls.push({ id, props }); return { id, ...props }; },
      remove: async () => {},
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
      onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
      onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
      onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) },
    },
    notifications: {
      create: (id, opts) => { state.notifications.push({ id, ...(opts || {}) }); },
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
  };
  return { chrome, state, listeners };
}

function createMockFetch({ timetable, failCompletion = false } = {}) {
  const state = { calls: [], ends: [] };
  const data = timetable || { study_blocks: [], breaks: [], next_study_block: null };
  const fetchMock = async (input, init = {}) => {
    const url = String(input);
    const method = init.method || 'GET';
    state.calls.push({ url, method, body: init.body });
    if (failCompletion && url.includes(`/session/${SESSION_ID}/end`) && method === 'PUT') {
      state.ends.push(JSON.parse(init.body));
      return { ok: false, status: 500, json: async () => ({}) };
    }
    if (url.endsWith('/study-plans/timetable')) {
      return { ok: true, status: 200, json: async () => ({ success: true, data }) };
    }
    if (/\/session\/[^/]+\/end$/.test(url) && method === 'PUT') {
      state.ends.push(JSON.parse(init.body));
      return { ok: true, status: 200, json: async () => ({ success: true, data: { session: { id: SESSION_ID, status: 'completed' } } }) };
    }
    if (/\/session\/[^/]+$/.test(url)) {
      return { ok: true, status: 200, json: async () => ({ success: true, data: { session: { id: SESSION_ID, status: 'completed' } } }) };
    }
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  };
  return { fetchMock, state };
}

async function bootStudy({ timetable, failCompletion = false, sessionRuntime = null, tabUrl = 'https://example.com/' } = {}) {
  const { chrome, state, listeners } = createMockChrome({ sessionRuntime, tabUrl });
  const { fetchMock, state: fetchState } = createMockFetch({ timetable, failCompletion });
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
  });
  vm.runInContext(patched, context);
  const monitor = context.__monitor;
  await settle(30);
  return { monitor, state, listeners, fetchState };
}

const PHYSICS_BLOCK = {
  id: 'block_physics_1', subject: 'Physics', scheduled_start: '10:00',
  scheduled_end: '11:30', duration_minutes: 90, completed: false, break_after_id: 'break_1'
};
const CHEM_BLOCK = {
  id: 'block_chem_2', subject: 'Chemistry', scheduled_start: '11:45',
  scheduled_end: '13:00', duration_minutes: 75, completed: false, break_after_id: null
};
const TIMETABLE = {
  study_blocks: [PHYSICS_BLOCK, CHEM_BLOCK],
  breaks: [{ id: 'break_1', duration_minutes: 15 }],
  next_study_block: PHYSICS_BLOCK
};

function settle(ms = 30) { return new Promise((r) => setTimeout(r, ms)); }

function dispatchMessage(listeners, message) {
  return new Promise((resolve, reject) => {
    let anyListener = false;
    for (const fn of listeners.onMessage) {
      anyListener = true;
      const rv = fn(message, null, (result) => resolve(result));
      if (rv) break;
    }
    if (!anyListener) reject(new Error('no message listener registered'));
  });
}

function makeStudyRuntime({ deadlineOffsetMs = -1000 } = {}) {
  return {
    sessionActive: true,
    backendSessionId: SESSION_ID,
    startTime: Date.now() - 1000,
    blockedCount: 0,
    lifecycleState: 'STUDY_ACTIVE',
    lifecycleMessage: 'Study session active.',
    lifecycleDetail: '',
    study: {
      entryId: 'block_physics_1', sessionId: SESSION_ID, subject: 'Physics',
      durationMinutes: 90, deadline: Date.now() + deadlineOffsetMs, completed: false,
      block: PHYSICS_BLOCK
    },
    break: null,
    transition: null
  };
}

test('study lifecycle: start → expire study → BREAK_ACTIVE (idempotent)', async () => {
  const { monitor, state, fetchState } = await bootStudy({ timetable: TIMETABLE });

  monitor.lifecycleState = 'SESSION_SELECTION';
  const result = await monitor.startStudySession('block_physics_1');
  assert.equal(result.success, true);
  assert.equal(monitor.lifecycleState, 'STUDY_ACTIVE');
  assert.equal(monitor.study.subject, 'Physics');
  assert.equal(monitor.study.durationMinutes, 90);
  assert.ok(monitor.study.deadline > Date.now());
  assert.equal(state.alarms.get('ws-study-complete'), monitor.study.deadline);

  const startCall = fetchState.calls.find((c) => c.url.endsWith('/session/start'));
  assert.ok(startCall, 'POST /session/start called');
  assert.equal(JSON.parse(startCall.body).timetable_entry_id, 'block_physics_1');

  // Duplicate start is rejected.
  const dup = await monitor.startStudySession('block_chem_2');
  assert.equal(dup.success, false);

  // Study deadline reached -> completion flow.
  monitor.study.deadline = Date.now() - 1000;
  await monitor.onAlarm({ name: 'ws-study-complete' });

  assert.equal(monitor.lifecycleState, 'BREAK_ACTIVE');
  assert.equal(fetchState.ends.length, 1, 'completion persisted exactly once');
  assert.ok(state.notifications.some((n) => n.title === '🎉 Session completed!' && n.message.includes('Physics')));
  assert.equal(monitor.sessionActive, false);
  assert.ok(state.alarms.get('ws-break-complete') > 0, 'break deadline alarm scheduled');

  // Idempotent: repeated completion does not re-POST.
  const endsBefore = fetchState.ends.length;
  await monitor.onAlarm({ name: 'ws-study-complete' });
  assert.equal(fetchState.ends.length, endsBefore);
});

test('study lifecycle: break completes -> TRANSITION_ACTIVE -> redirect + expiry -> READY', async () => {
  const { monitor, state } = await bootStudy({ timetable: TIMETABLE });

  monitor.lifecycleState = 'SESSION_SELECTION';
  await monitor.startStudySession('block_physics_1');
  monitor.study.deadline = Date.now() - 1;
  await monitor.onAlarm({ name: 'ws-study-complete' });
  assert.equal(monitor.lifecycleState, 'BREAK_ACTIVE');

  await monitor.onAlarm({ name: 'ws-break-complete' });
  assert.equal(monitor.lifecycleState, 'TRANSITION_ACTIVE');
  assert.equal(monitor.transitionRuntime.nextStudy.subject, 'Physics');
  assert.ok(state.notifications.some((n) => n.title === '⏰ Break is over' && n.message.includes('Physics')));
  assert.ok(state.notifications.some((n) => n.title === 'Ready to focus?' && n.message.includes('Physics')));

  // Transition redirects distracting navigation to the transition page.
  await monitor.enforceTransitionRedirect({ id: 1, url: 'https://instagram.com/' });
  assert.ok(
    state.tabsUpdateCalls.some((c) => c.props.url.includes('transition.html')),
    `expected redirect to transition page, got ${JSON.stringify(state.tabsUpdateCalls)}`
  );

  // Transition expires -> normal browsing state, no auto study start.
  await monitor.onAlarm({ name: 'ws-transition-end' });
  assert.equal(monitor.lifecycleState, 'READY');
  assert.equal(monitor.transitionMode, false);
  assert.equal(monitor.study.completed, true);
  assert.equal(monitor.sessionActive, false);
});

test('study lifecycle: missing break -> READY; missing next -> transition ends safely', async () => {
  const timetable = { study_blocks: [PHYSICS_BLOCK], breaks: [], next_study_block: null };
  const { monitor } = await bootStudy({ timetable });
  monitor.lifecycleState = 'SESSION_SELECTION';
  const result = await monitor.startStudySession('block_physics_1');
  assert.equal(result.success, true);
  monitor.study.deadline = Date.now() - 1;
  await monitor.onAlarm({ name: 'ws-study-complete' });
  assert.equal(monitor.lifecycleState, 'READY');
  assert.equal(monitor.breakRuntime, null);

  const { monitor: m2 } = await bootStudy({
    timetable: { study_blocks: [PHYSICS_BLOCK], breaks: [{ id: 'break_1', duration_minutes: 10 }], next_study_block: null }
  });
  m2.lifecycleState = 'SESSION_SELECTION';
  await m2.startStudySession('block_physics_1');
  m2.study.deadline = Date.now() - 1;
  await m2.onAlarm({ name: 'ws-study-complete' });
  assert.equal(m2.lifecycleState, 'BREAK_ACTIVE');
  await m2.onAlarm({ name: 'ws-break-complete' });
  assert.equal(m2.lifecycleState, 'READY');
});

test('study lifecycle: backend failure during completion -> retry alarm, no false completion', async () => {
  const { monitor, state, fetchState } = await bootStudy({ timetable: TIMETABLE, failCompletion: true });
  monitor.lifecycleState = 'SESSION_SELECTION';
  await monitor.startStudySession('block_physics_1');
  monitor.study.deadline = Date.now() - 1;
  await monitor.onAlarm({ name: 'ws-study-complete' });
  assert.equal(monitor.study.completed, false, 'study not marked completed on backend failure');
  assert.equal(monitor.lifecycleState, 'STUDY_ACTIVE', 'retries instead of falsely completing');
  assert.ok(state.alarms.get('ws-study-complete'), 'retry alarm scheduled');
  assert.equal(fetchState.ends.length, 1, 'completion attempted once per alarm');
  assert.equal(state.notifications.some((n) => n.title === '🎉 Session completed!'), false, 'no celebration on failure');
});

test('study lifecycle: message channel (open_session_selector, start_study_session, get_status)', async () => {
  const { monitor, listeners } = await bootStudy({ timetable: TIMETABLE });

  // open_session_selector returns eligible blocks derived from the timetable.
  const sel = await dispatchMessage(listeners, { action: 'open_session_selector' });
  assert.equal(sel.success, true);
  assert.equal(monitor.lifecycleState, 'SESSION_SELECTION');
  assert.equal(sel.blocks.length, 2);
  assert.equal(sel.blocks[0].subject, 'Physics');
  assert.equal(sel.blocks[0].duration_minutes, 90);
  assert.ok(sel.nextStudy && sel.nextStudy.subject === 'Physics');

  // start_study_session -> STUDY_ACTIVE.
  const started = await dispatchMessage(listeners, { action: 'start_study_session', entryId: 'block_physics_1' });
  assert.equal(started.success, true);
  assert.equal(monitor.lifecycleState, 'STUDY_ACTIVE');

  // get_status reflects the active study.
  const status = await dispatchMessage(listeners, { action: 'get_status' });
  assert.equal(status.success, true);
  assert.equal(status.state.lifecycleState, 'STUDY_ACTIVE');
  assert.equal(status.state.study.subject, 'Physics');
  assert.ok(status.state.study.deadline > Date.now());
});

test('study lifecycle: expired study deadline restore (via storage.session) -> BREAK_ACTIVE', async () => {
  const runtime = makeStudyRuntime({ deadlineOffsetMs: -1000 });
  const { monitor, fetchState } = await bootStudy({ timetable: TIMETABLE, sessionRuntime: runtime });
  await settle(120);
  assert.equal(monitor.lifecycleState, 'BREAK_ACTIVE');
  assert.equal(fetchState.ends.length, 1, 'completion retried after restart');
});

test('study lifecycle: transition deadline restore -> TRANSITION_ACTIVE + expiry to READY', async () => {
  const runtime = makeStudyRuntime();
  runtime.study.completed = true;
  runtime.lifecycleState = 'TRANSITION_ACTIVE';
  runtime.transition = { nextStudy: CHEM_BLOCK, deadline: Date.now() + 60000 };
  const { monitor } = await bootStudy({ timetable: TIMETABLE, sessionRuntime: runtime });
  assert.equal(monitor.lifecycleState, 'TRANSITION_ACTIVE');
  assert.equal(monitor.transitionMode, true);
  await monitor.onAlarm({ name: 'ws-transition-end' });
  assert.equal(monitor.lifecycleState, 'READY');
});

test('study lifecycle: persistent runtime round-trip after start', async () => {
  const { monitor, state } = await bootStudy({ timetable: TIMETABLE });
  monitor.lifecycleState = 'SESSION_SELECTION';
  await monitor.startStudySession('block_physics_1');
  assert.equal(monitor.backendSessionId, SESSION_ID, 'backend session id recorded on the monitor');
  const runtime = state.sessionSet
    .filter((o) => o.workspaceActiveSessionRuntime)
    .map((o) => o.workspaceActiveSessionRuntime)
    .pop();
  assert.ok(runtime, 'runtime persisted to chrome.storage.session');
  assert.equal(runtime.lifecycleState, 'STUDY_ACTIVE');
  assert.equal(runtime.backendSessionId, SESSION_ID, 'persisted runtime carries the backend session id so a reopened popup can recover the active session');
  assert.equal(runtime.study.entryId, 'block_physics_1');
  assert.equal(runtime.study.sessionId, SESSION_ID);
  assert.ok(runtime.study.deadline > Date.now());
});
