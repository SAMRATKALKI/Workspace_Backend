'use strict';
/**
 * WorkSpace extension background worker — timetable session selector tests
 * (Part 1: fetch + response validation for the `open_session_selector`
 * message used by the popup's two-column selector).
 *
 * VM context loads the real `WorkSpaceMonitor` (same pattern as
 * tests/lifecycle/study_lifecycle.test.js and tests/layer1_harness).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');

const PHYSICS_BLOCK = {
    id: 'block_physics_1', subject: 'Physics', scheduled_start: '10:00',
    scheduled_end: '11:30', duration_minutes: 90, completed: false, break_after_id: 'break_1'
};
const CHEM_BLOCK = {
    id: 'block_chem_2', subject: 'Chemistry', scheduled_start: '11:45',
    scheduled_end: '13:00', duration_minutes: 75, completed: false, break_after_id: null
};
const BREAK_ENTRY = { id: 'break_1', entry_type: 'break', duration_minutes: 15 };

function createMockChrome({ sessionRuntime = null } = {}) {
    const state = { fetches: [] };
    const listeners = { onMessage: [] };
    const chrome = {
        runtime: {
            onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
            sendMessage: async () => ({ success: true }),
            getURL: (p) => `chrome-extension://test/${p}`
        },
        tabs: {
            query: async () => [],
            get: async (id) => ({ id, url: 'https://example.com/' }),
            update: async () => ({}),
            remove: async () => {},
            onUpdated: { addListener: () => {} },
            onActivated: { addListener: () => {} },
            onCreated: { addListener: () => {} },
            onRemoved: { addListener: () => {} }
        },
        storage: {
            local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
            session: {
                get: async () => (sessionRuntime ? { workspaceActiveSessionRuntime: sessionRuntime } : {}),
                set: async () => {},
                remove: async () => {}
            },
            onChanged: { addListener: () => {} }
        },
        notifications: { create: () => {}, clear: () => {} },
        alarms: {
            create: () => {}, onAlarm: { addListener: () => {} },
            getAll: async () => [], clearAll: async () => {}, clear: async () => {}
        },
        action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} }
    };
    return { chrome, state, listeners };
}

function okJson(data) {
    return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) };
}

function createMockFetch(respondWith, throwError = null) {
    const state = { calls: [] };
    const genericOk = () => ({ ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) });
    let timetableCallIndex = 0;
    const fetchMock = async (input, init = {}) => {
        const url = String(input);
        state.calls.push({ url, method: init.method || 'GET', headers: init.headers, body: init.body });
        if (throwError) throw new Error(throwError);
        if (typeof respondWith === 'function') {
            return respondWith(url, timetableCallIndex++, init);
        }
        if (!url.endsWith('/study-plans/timetable')) return genericOk();
        const responses = Array.isArray(respondWith) ? respondWith : [respondWith];
        const response = responses[Math.min(timetableCallIndex, responses.length - 1)];
        timetableCallIndex += 1;
        return response;
    };
    return { fetchMock, state };
}

async function bootBackground({ respondWith, throwError, sessionRuntime } = {}) {
    const { chrome, state, listeners } = createMockChrome({ sessionRuntime });
    const { fetchMock, state: fetchState } = createMockFetch(respondWith, throwError);
    const patched = BACKGROUND_SRC.replace('new WorkSpaceMonitor();', 'globalThis.__monitor = new WorkSpaceMonitor();');
    const context = vm.createContext({
        chrome,
        fetch: fetchMock,
        importScripts: () => {},
        console,
        Headers: globalThis.Headers,
        URL: globalThis.URL,
        URLSearchParams: globalThis.URLSearchParams,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval
    });
    vm.runInContext(patched, context);
    const monitor = context.__monitor;
    await new Promise((r) => setTimeout(r, 30));
    return { monitor, state, listeners, context, fetchState };
}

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

test('open_session_selector: valid timetable → normalized payload with blocks and nextStudy', async () => {
    const respondWith = okJson({
        success: true,
        data: {
            has_timetable: true,
            has_plan: true,
            study_blocks: [PHYSICS_BLOCK, CHEM_BLOCK],
            breaks: [BREAK_ENTRY],
            next_study_block: PHYSICS_BLOCK
        }
    });
    const { monitor, listeners, fetchState } = await bootBackground({ respondWith });
    monitor.extensionAuth = { ...monitor.extensionAuth, token: 'test-token', tokenUpdatedAt: Date.now(), status: 'authenticated' };

    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });

    assert.equal(response.success, true);
    assert.equal(response.hasTimetable, true);
    assert.equal(response.hasPlan, true);
    assert.deepEqual(response.blocks, [PHYSICS_BLOCK, CHEM_BLOCK]);
    assert.deepEqual(response.breaks, [BREAK_ENTRY]);
    assert.equal(response.nextStudy.id, 'block_physics_1');
    assert.equal(response.nextStudy.subject, 'Physics');
    const timetableFetches = fetchState.calls.filter((c) => c.url.endsWith('/study-plans/timetable'));
    assert.equal(timetableFetches.length, 1, 'exactly one timetable fetch');
    assert.equal(timetableFetches[0].url, 'http://localhost:8000/study-plans/timetable');
    assert.equal(timetableFetches[0].method, 'GET');
    assert.equal(timetableFetches[0].headers.get('Authorization'), 'Bearer test-token');
});

test('open_session_selector: empty timetable → success with empty blocks', async () => {
    const respondWith = okJson({
        success: true,
        data: { has_timetable: false, has_plan: false, study_blocks: [], breaks: [], next_study_block: null }
    });
    const { monitor, listeners } = await bootBackground({ respondWith });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, true);
    assert.equal(response.hasTimetable, false);
    assert.equal(response.hasPlan, false);
    assert.deepEqual(response.blocks, []);
    assert.deepEqual(response.breaks, []);
    assert.equal(response.nextStudy, null);
});

test('open_session_selector: break-only plan → hasTimetable false, hasPlan true', async () => {
    const respondWith = okJson({
        success: true,
        data: { has_timetable: false, has_plan: true, study_blocks: [], breaks: [BREAK_ENTRY], next_study_block: null }
    });
    const { monitor, listeners } = await bootBackground({ respondWith });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, true);
    assert.equal(response.hasTimetable, false);
    assert.equal(response.hasPlan, true);
    assert.deepEqual(response.blocks, []);
    assert.equal(response.nextStudy, null);
});

test('open_session_selector: HTTP 401 → auth error', async () => {
    const { monitor, listeners } = await bootBackground({ respondWith: { ok: false, status: 401, json: async () => ({}) } });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'auth');
});

test('open_session_selector: HTTP 403 → auth error', async () => {
    const { monitor, listeners } = await bootBackground({ respondWith: { ok: false, status: 403, json: async () => ({}) } });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'auth');
});

test('open_session_selector: HTTP 500 → backend error', async () => {
    const { monitor, listeners } = await bootBackground({ respondWith: { ok: false, status: 500, json: async () => ({}) } });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'backend');
});

test('open_session_selector: HTTP 503 → backend error', async () => {
    const { monitor, listeners } = await bootBackground({ respondWith: { ok: false, status: 503, json: async () => ({}) } });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'backend');
});

test('open_session_selector: invalid envelope → invalid error', async () => {
    const { monitor, listeners } = await bootBackground({ respondWith: okJson({ success: true, data: {} }) });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'invalid');
});

test('open_session_selector: invalid JSON body → invalid error', async () => {
    const respondWith = { ok: true, status: 200, json: async () => { throw new Error('Unexpected token'); } };
    const { monitor, listeners } = await bootBackground({ respondWith });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'invalid');
});

test('open_session_selector: network failure → network error', async () => {
    const { monitor, listeners } = await bootBackground({ respondWith: null, throwError: 'Network unreachable' });
    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });
    assert.equal(response.success, false);
    assert.equal(response.error, 'network');
});

function startOkResponder() {
    return (url) => url.endsWith('/session/start')
        ? okJson({ success: true, data: { session: { id: 'sess_physics', timetable_entry_id: PHYSICS_BLOCK.id, status: 'active' } } })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
}

test('start_session with timetable_entry_id sends timetable_entry_id to backend', async () => {
    const { monitor, listeners, fetchState } = await bootBackground({ respondWith: startOkResponder() });
    monitor.extensionAuth.status = 'authenticated';
    monitor.lifecycleState = 'READY';

    const response = await dispatchMessage(listeners, { action: 'start_session', timetable_entry_id: PHYSICS_BLOCK.id });

    assert.equal(response.success, true, response.error);
    const startCalls = fetchState.calls.filter((c) => c.url.endsWith('/session/start'));
    assert.equal(startCalls.length, 1, 'exactly one POST /session/start');
    const body = JSON.parse(startCalls[0].body);
    assert.equal(body.timetable_entry_id, PHYSICS_BLOCK.id, 'sends the selected timetable entry ID');
    assert.equal(startCalls[0].method, 'POST');
});

test('createBackendSession without timetable entry sends generic body', async () => {
    const respondWith = (url) => url.endsWith('/session/start')
        ? okJson({ success: true, data: { session: { id: 'sess_generic' } } })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor, fetchState } = await bootBackground({ respondWith });
    const session = await monitor.createBackendSession(null);
    assert.equal(session.id, 'sess_generic');
    const startCalls = fetchState.calls.filter((c) => c.url.endsWith('/session/start'));
    assert.equal(startCalls.length, 1);
    assert.equal(JSON.parse(startCalls[0].body).timetable_entry_id, undefined, 'no timetable_entry_id for generic start');
});

test('createBackendSession with timetable entry sends timetable_entry_id', async () => {
    const respondWith = (url) => url.endsWith('/session/start')
        ? okJson({ success: true, data: { session: { id: 'sess_study', timetable_entry_id: PHYSICS_BLOCK.id } } })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor, fetchState } = await bootBackground({ respondWith });
    const session = await monitor.createBackendSession(PHYSICS_BLOCK.id);
    assert.equal(JSON.parse(fetchState.calls.filter((c) => c.url.endsWith('/session/start'))[0].body).timetable_entry_id, PHYSICS_BLOCK.id);
    assert.equal(session.id, 'sess_study');
});

test('reconcileExistingSession: adopts active backend session (no POST /session/start)', async () => {
    const respondWith = (url) => url.endsWith('/session/focus/current')
        ? okJson({ success: true, session_active: true, session_id: 'sess_active_1', session_start: new Date(Date.now() - 600000).toISOString() })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor, fetchState } = await bootBackground({ respondWith });
    monitor.lifecycleState = 'READY';

    const adopted = await monitor.reconcileExistingSession();

    assert.equal(adopted, true);
    assert.equal(monitor.sessionActive, true);
    assert.equal(monitor.backendSessionId, 'sess_active_1');
    assert.equal(monitor.lifecycleState, 'ACTIVE');
    assert.ok(monitor.startTime > 0);
    const startCalls = fetchState.calls.filter((c) => c.url.endsWith('/session/start'));
    assert.equal(startCalls.length, 0, 'no new session created when one is already active');
});

test('start_session with timetable_entry_id sets study state from backend response', async () => {
    const respondWith = (url) => url.endsWith('/session/start')
        ? okJson({ success: true, data: { session: { id: 'sess_physics', timetable_entry_id: PHYSICS_BLOCK.id, subject: 'Physics', goal_minutes: 90, status: 'active' } } })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor, listeners } = await bootBackground({ respondWith });
    monitor.extensionAuth.status = 'authenticated';
    monitor.lifecycleState = 'READY';

    const response = await dispatchMessage(listeners, { action: 'start_session', timetable_entry_id: PHYSICS_BLOCK.id });

    assert.equal(response.success, true, response.error);
    assert.equal(monitor.study && monitor.study.subject, 'Physics');
    assert.equal(monitor.study && monitor.study.durationMinutes, 90);
    assert.equal(monitor.study && monitor.study.entryId, PHYSICS_BLOCK.id);
    assert.equal(monitor.getPublicState().session.study && monitor.getPublicState().session.study.subject, 'Physics');
});

test('reconcileExistingSession: adopts active session into study state', async () => {
    const respondWith = (url) => url.endsWith('/session/focus/current')
        ? okJson({ success: true, session_active: true, session_id: 'sess_active_1', subject: 'Physics', timetable_entry_id: 'entry_physics_1', duration_minutes: 90, session_start: new Date(Date.now() - 600000).toISOString() })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor } = await bootBackground({ respondWith });

    const adopted = await monitor.reconcileExistingSession();

    assert.equal(adopted, true);
    assert.ok(monitor.study, 'study state set');
    assert.equal(monitor.study.subject, 'Physics');
    assert.equal(monitor.study.durationMinutes, 90);
    assert.equal(monitor.study.entryId, 'entry_physics_1');
    assert.equal(monitor.getPublicState().session.study && monitor.getPublicState().session.study.subject, 'Physics');
});

test('restoreLifecycleState restores study after popup reopen/service-worker restart', async () => {
    const runtime = {
        sessionActive: true,
        backendSessionId: 'sess_x',
        startTime: Date.now() - 60000,
        blockedCount: 0,
        lifecycleState: 'ACTIVE',
        lifecycleMessage: 'Session active.',
        lifecycleDetail: '',
        study: { entryId: 'entry_x', subject: 'Physics', durationMinutes: 90 },
        persistedAt: Date.now()
    };
    const { monitor } = await bootBackground({ respondWith: (url) => ({ ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) }), sessionRuntime: runtime });

    assert.equal(monitor.sessionActive, true);
    assert.ok(monitor.study, 'study state restored');
    assert.equal(monitor.study.subject, 'Physics');
    assert.equal(monitor.study.durationMinutes, 90);
    assert.equal(monitor.study.entryId, 'entry_x');
});

test('stopSession clears study state', async () => {
    const respondWith = (url) => url.endsWith('/session/focus/current')
        ? okJson({ success: true, session_active: true, session_id: 'sess_active_1', subject: 'Physics', timetable_entry_id: 'entry_physics_1', duration_minutes: 90, session_start: new Date(Date.now() - 600000).toISOString() })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor } = await bootBackground({ respondWith });
    monitor.lifecycleState = 'READY';
    assert.equal(await monitor.reconcileExistingSession(), true);
    assert.ok(monitor.study);

    const stop = await monitor.stopSession();
    assert.equal(stop.success, true);
    assert.equal(monitor.study, null);
});

test('reconcileExistingSession: returns false when focus/current reports no active session', async () => {
    const respondWith = (url) => url.endsWith('/session/focus/current')
        ? okJson({ success: true, session_active: false, session_start: null })
        : { ok: true, status: 200, json: async () => ({ success: true }), text: async () => JSON.stringify({ success: true }) };
    const { monitor } = await bootBackground({ respondWith });
    monitor.lifecycleState = 'READY';
    assert.equal(await monitor.reconcileExistingSession(), false);
    assert.equal(monitor.sessionActive, false);
    assert.equal(monitor.lifecycleState, 'READY');
});

test('startSession reconciles existing active session instead of creating one', async () => {
    const calls = [];
    const respondWith = (url) => {
        calls.push(url);
        if (url.endsWith('/session/focus/current')) {
            return okJson({ success: true, session_active: true, session_id: 'sess_existing', session_start: new Date(Date.now() - 60000).toISOString() });
        }
        return { ok: false, status: 409, json: async () => ({ detail: 'An active session already exists for this user' }), text: async () => JSON.stringify({ detail: 'An active session already exists for this user' }) };
    };
    const { monitor, listeners } = await bootBackground({ respondWith });
    monitor.extensionAuth.status = 'authenticated';
    // Simulate the extension believing it is idle while the backend is active.
    monitor.sessionActive = false;
    monitor.backendSessionId = null;
    monitor.lifecycleState = 'READY';

    const response = await dispatchMessage(listeners, { action: 'start_session' });

    assert.equal(response.success, true, response.error);
    assert.equal(response.alreadyActive, true);
    assert.equal(monitor.sessionActive, true);
    assert.equal(monitor.backendSessionId, 'sess_existing');
    assert.equal(monitor.lifecycleState, 'ACTIVE');
    assert.equal(calls.filter((u) => u.endsWith('/session/start')).length, 0, 'no POST /session/start when reconciled');
});

test('open_session_selector: retries with forced token refresh on 401 when authenticated', async () => {
    const responses = [
        { ok: false, status: 401, json: async () => ({ detail: 'Invalid or missing authentication token' }) },
        okJson({
            success: true,
            data: { has_timetable: true, has_plan: true, study_blocks: [PHYSICS_BLOCK], breaks: [], next_study_block: PHYSICS_BLOCK }
        })
    ];
    const { monitor, listeners, fetchState } = await bootBackground({ respondWith: responses });
    monitor.extensionAuth.status = 'authenticated';

    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });

    assert.equal(response.success, true, response.error);
    assert.equal(response.blocks.length, 1);
    const timetableFetches = fetchState.calls.filter((c) => c.url.endsWith('/study-plans/timetable'));
    assert.equal(timetableFetches.length, 2, 'retries once on 401 when authenticated');
});

test('open_session_selector: no retry on 401 when not authenticated', async () => {
    const responses = [{ ok: false, status: 401, json: async () => ({ detail: 'nope' }) }];
    const { monitor, listeners, fetchState } = await bootBackground({ respondWith: responses });
    monitor.extensionAuth.status = 'unauthenticated';

    const response = await dispatchMessage(listeners, { action: 'open_session_selector' });

    assert.equal(response.success, false);
    assert.equal(response.error, 'auth');
    const timetableFetches = fetchState.calls.filter((c) => c.url.endsWith('/study-plans/timetable'));
    assert.equal(timetableFetches.length, 1, 'no retry when unauthenticated');
});
