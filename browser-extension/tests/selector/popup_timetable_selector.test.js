'use strict';
/**
 * Popup controller — timetable session selector tests (Part 1).
 *
 * Loads the real popup_simple.js in a VM against a minimal DOM shim and
 * verifies: Start Session opens the selector, valid timetable entries
 * render in two columns, and failure states are distinguished instead of
 * silently becoming an empty timetable.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const POPUP_SRC = fs.readFileSync(path.join(EXT_ROOT, 'popup_simple.js'), 'utf8');

const PHYSICS = {
    id: 'block_physics_1', subject: 'Physics', scheduled_start: '10:00',
    scheduled_end: '11:30', duration_minutes: 90, completed: false, break_after_id: 'break_1'
};
const CHEM = {
    id: 'block_chem_2', subject: 'Chemistry', scheduled_start: '11:45',
    scheduled_end: '13:00', duration_minutes: 75, completed: false, break_after_id: null
};

const POPUP_IDS = [
    'view-loading', 'view-unauth', 'view-onboarding', 'view-complete',
    'appPill', 'globalError', 'openSignInBtn', 'openSignUpBtn', 'continueOnboardingBtn',
    'signOutBtnIncomplete', 'signOutBtnComplete', 'openDashboardBtn', 'openTimetableBtn',
    'onboardingUser', 'completeUser', 'status', 'substatus', 'detail', 'extensionStatus',
    'sessionInfo', 'startBtn', 'stopBtn', 'timer', 'currentWork', 'blockedList', 'lastBlocked',
    'timetableSelector', 'timetableSelectorState', 'timetableSelectorList', 'timetableSelectorError',
    'timetableSelectorRetry', 'retryTimetableBtn'
];

function makeElement(id) {
    const el = {
        id,
        className: '',
        style: {},
        disabled: false,
        children: [],
        listeners: {},
        classList: {
            _set: new Set(),
            add(c) { this._set.add(c); },
            remove(c) { this._set.delete(c); },
            toggle(c, force) { const on = force === undefined ? !this._set.has(c) : !!force; if (on) this._set.add(c); else this._set.delete(c); },
            contains(c) { return this._set.has(c); }
        },
        setAttribute() {},
        appendChild(child) { this.children.push(child); return child; },
        addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
        click() { (this.listeners.click || []).forEach((fn) => fn()); }
    };
    // Real DOM clears child nodes when textContent is set to '' — emulate that.
    let text = '';
    Object.defineProperty(el, 'textContent', {
        get() { return text; },
        set(v) { text = v == null ? '' : String(v); if (text === '') el.children = []; }
    });
    return el;
}

function makeDocument(els) {
    return {
        getElementById: (id) => (els.has(id) ? els.get(id) : null),
        createElement: () => makeElement(null),
        addEventListener() {}
    };
}

function setupPopup(initialResponse, startResponse = null) {
    const els = new Map();
    for (const id of POPUP_IDS) els.set(id, makeElement(id));
    const sendCalls = [];
    let response = initialResponse;
    let startResp = startResponse;
    const chrome = {
        runtime: {
            onMessage: { addListener: () => {} },
            sendMessage: async (msg) => { sendCalls.push(msg); return msg.action === 'start_session' ? startResp : response; },
            getURL: (p) => `chrome-extension://test/${p}`
        },
        storage: {
            local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
            onChanged: { addListener: () => {} }
        },
        tabs: { create: async () => {} }
    };
    const context = vm.createContext({
        document: makeDocument(els),
        chrome,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        URL: globalThis.URL
    });
    vm.runInContext(POPUP_SRC, context);
    // Top-level `class` bindings are not on the vm context global — instantiate via eval.
    vm.runInContext('globalThis.__popup = new PopupController()', context);
    return {
        context,
        els,
        sendCalls,
        setResponse: (v) => { response = v; },
        setStartResponse: (v) => { startResp = v; }
    };
}

const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

test('popup: start session opens selector; valid timetable renders two-column entries (duplicates dropped)', async () => {
    const response = {
        success: true,
        hasTimetable: true,
        hasPlan: true,
        blocks: [PHYSICS, CHEM, { ...PHYSICS }, { subject: 'no id' }, { id: 'x', subject: 'X' }],
        breaks: [{ id: 'break_1', entry_type: 'break', duration_minutes: 15 }],
        nextStudy: PHYSICS
    };
    const { context, els, sendCalls } = setupPopup(response);
    const popup = context.__popup;
    await settle();

    popup.openTimetableSelector();
    assert.equal(popup.selectorState, 'loading');

    await settle();
    assert.equal(popup.selectorState, 'entries');
    assert.deepEqual(Array.from(popup.selectorBlocks.map((b) => b.id)), [PHYSICS.id, CHEM.id, 'x']);

    const list = els.get('timetableSelectorList');
    assert.equal(list.children.length, 3, 'renders one item per sanitized block');
    assert.equal(list.children[0].children[0].textContent, 'Physics');
    assert.match(list.children[0].children[1].textContent, /10:00 – 11:30/);
    assert.match(list.children[0].children[1].textContent, /90 min/);
    assert.equal(list.children[1].children[0].textContent, 'Chemistry');
    assert.equal(list.children[2].children[0].textContent, 'X');
    assert.equal(list.children[2].className, 'timetable-item');

    assert.equal(sendCalls.some((c) => c.action === 'open_session_selector'), true, 'start session opened the selector via background message');

    // Clicking Start Session again re-fetches the timetable.
    const before = sendCalls.length;
    els.get('startBtn').click();
    await settle();
    assert.equal(sendCalls.length, before + 1, 'Start Session click triggers open_session_selector');
    assert.equal(popup.selectorState, 'entries');

    clearInterval(popup.timerInterval);
});

test('popup: duplicate entries with the same id are dropped from the selector', async () => {
    const response = {
        success: true,
        hasTimetable: true,
        hasPlan: true,
        blocks: [PHYSICS, { ...PHYSICS }],
        breaks: [],
        nextStudy: null
    };
    const { context, els, sendCalls } = setupPopup(response);
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorBlocks.length, 1);
    assert.equal(els.get('timetableSelectorList').children.length, 1);
    clearInterval(popup.timerInterval);
});

test('popup: success with entries but completed flag renders completed styling', async () => {
    const completedBlock = { ...PHYSICS, completed: true, subject: 'Physics (done)' };
    const response = {
        success: true,
        hasTimetable: true,
        hasPlan: true,
        blocks: [completedBlock],
        breaks: [],
        nextStudy: null
    };
    const { context, els } = setupPopup(response);
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    const item = els.get('timetableSelectorList').children[0];
    assert.equal(item.className, 'timetable-item completed');
    assert.equal(item.children[0].textContent, 'Physics (done)');
    clearInterval(popup.timerInterval);
});

test('popup: genuinely empty timetable shows the empty state (not the no-timetable state)', async () => {
    const response = {
        success: true,
        hasTimetable: false,
        hasPlan: true,
        blocks: [],
        breaks: [],
        nextStudy: null
    };
    const { context, els } = setupPopup(response);
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'empty');
    assert.equal(els.get('timetableSelectorState').textContent, 'No study blocks scheduled for today.');
    assert.equal(els.get('timetableSelectorList').children.length, 0);
    clearInterval(popup.timerInterval);
});

test('popup: break-only plan shows empty state with hasPlan', async () => {
    const response = {
        success: true,
        hasTimetable: false,
        hasPlan: true,
        blocks: [],
        breaks: [{ id: 'break_1', entry_type: 'break', duration_minutes: 15 }],
        nextStudy: null
    };
    const { context, els } = setupPopup(response);
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'empty');
    clearInterval(popup.timerInterval);
});

test('popup: no timetable at all shows the "created yet" state', async () => {
    const response = {
        success: true,
        hasTimetable: false,
        hasPlan: false,
        blocks: [],
        breaks: [],
        nextStudy: null
    };
    const { context, els } = setupPopup(response);
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'noplan');
    assert.equal(els.get('timetableSelectorState').textContent, 'No timetable has been created yet.');
    clearInterval(popup.timerInterval);
});

test('popup: authentication failure → auth error state with retry', async () => {
    const { context, els } = setupPopup({ success: false, error: 'auth', message: 'Sign in to WorkSpace to view your schedule.' });
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'error:auth');
    assert.match(els.get('timetableSelectorError').textContent, /Sign in required/);
    assert.equal(els.get('timetableSelectorError').classList.contains('hidden'), false);
    assert.equal(els.get('timetableSelectorRetry').classList.contains('hidden'), false);
    assert.equal(els.get('timetableSelectorList').children.length, 0);
    // The message is shown once (error line); the status line stays empty for errors.
    assert.equal(els.get('timetableSelectorState').textContent, '');
    clearInterval(popup.timerInterval);
});

test('popup: authenticated user with auth failure shows an auth-failure message (not "Sign in required")', async () => {
    const { context, els } = setupPopup({ success: false, error: 'auth', message: 'Authentication failed — the schedule could not be loaded. Please sign in again or try again.' });
    const popup = context.__popup;
    await settle();
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: { id: 'u1', name: 'Samrat Kalki', email: 'sam@example.com' }, updatedAt: Date.now() };
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'error:auth');
    assert.match(els.get('timetableSelectorError').textContent, /Authentication failed/);
    assert.doesNotMatch(els.get('timetableSelectorError').textContent, /Sign in required/);
    assert.equal(els.get('timetableSelectorState').textContent, '');
    clearInterval(popup.timerInterval);
});

test('popup: backend failure → backend error state', async () => {
    const { context } = setupPopup({ success: false, error: 'backend', message: 'Backend error (HTTP 500).' });
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'error:backend');
    clearInterval(popup.timerInterval);
});

test('popup: network failure → network error state', async () => {
    const { context } = setupPopup({ success: false, error: 'network', message: 'Could not reach the WorkSpace backend.' });
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'error:network');
    clearInterval(popup.timerInterval);
});

test('popup: invalid response → invalid error state (not silently empty)', async () => {
    const { context, els } = setupPopup({ success: false, error: 'invalid', message: 'Unexpected response from the WorkSpace backend.' });
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'error:invalid');
    assert.match(els.get('timetableSelectorError').textContent, /unexpected response/i);
    clearInterval(popup.timerInterval);
});

test('popup: malformed entries are dropped; click on entries does not call session start', async () => {
    const response = {
        success: true,
        hasTimetable: true,
        hasPlan: true,
        blocks: [
            { subject: 'NoIdHere' },
            { id: 'a', subject: 'A', duration_minutes: 30, scheduled_start: '13:00', scheduled_end: '13:30' },
            { id: 'a', subject: 'Duplicate' },
            { id: 'b', subject: 'B', duration_minutes: 'nope', scheduled_start: '14:00' }
        ],
        breaks: [],
        nextStudy: null
    };
    const { context, els, sendCalls } = setupPopup(response);
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.deepEqual(Array.from(popup.selectorBlocks.map((b) => b.id)), ['a', 'b']);
    assert.equal(popup.selectorBlocks[0].durationMinutes, 30);
    const sendsBefore = sendCalls.filter((c) => c.action === 'start_session').length;
    els.get('timetableSelectorList').children[0].click();
    await settle();
    assert.equal(sendCalls.filter((c) => c.action === 'start_session').length, sendsBefore, 'clicking an entry does not start a session');
    clearInterval(popup.timerInterval);
});

function timetableResponse() {
    return {
        success: true,
        hasTimetable: true,
        hasPlan: true,
        blocks: [PHYSICS, CHEM],
        breaks: [{ id: 'break_1', entry_type: 'break', duration_minutes: 15 }],
        nextStudy: PHYSICS
    };
}

function startOkResponse() {
    return {
        success: true,
        session: { id: 'sess_physics', timetable_entry_id: PHYSICS.id, status: 'active' },
        state: {
            lifecycleState: 'ACTIVE',
            session: { active: true, backendSessionId: 'sess_physics', startTime: Date.now(), blockedCount: 0 },
            message: 'Session active.'
        }
    };
}

test('popup: selecting a block enables Start Session and highlights it; deselect toggles', async () => {
    const { context, els } = setupPopup(timetableResponse());
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: { id: 'u1', name: 'Sam' }, updatedAt: Date.now() };
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert(popup.selectorState === 'entries');
    assert.equal(els.get('startBtn').disabled, true, 'no selection → Start disabled');

    popup.onSelectEntry(popup.selectorBlocks[0]);
    assert.equal(popup.selectorSelected.id, PHYSICS.id, 'selection uses timetable entry ID');
    assert.equal(els.get('startBtn').disabled, false, 'selection → Start enabled');
    assert(els.get('timetableSelectorList').children[0].className.includes('selected'), 'selected entry highlighted');

    popup.onSelectEntry(popup.selectorBlocks[0]);
    assert.equal(popup.selectorSelected, null, 're-click deselects');
    assert.equal(els.get('startBtn').disabled, true, 'no selection → Start disabled again');
    clearInterval(popup.timerInterval);
});

test('popup: completed blocks are not selectable; other blocks are', async () => {
    const response = {
        success: true,
        hasTimetable: true,
        hasPlan: true,
        blocks: [{ ...PHYSICS, completed: true }, { ...CHEM, completed: false }],
        breaks: [],
        nextStudy: CHEM
    };
    const { context, els } = setupPopup(response);
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: null, updatedAt: Date.now() };
    await settle();
    popup.openTimetableSelector();
    await settle();
    popup.onSelectEntry(popup.selectorBlocks[0]);
    assert.equal(popup.selectorSelected, null, 'completed entry not selectable');
    popup.onSelectEntry(popup.selectorBlocks[1]);
    assert.equal(popup.selectorSelected.id, CHEM.id, 'valid entry selectable');
    assert.equal(els.get('startBtn').disabled, false);
    clearInterval(popup.timerInterval);
});

test('popup: Start Session with selection sends start_session with timetable entry ID; becomes ACTIVE', async () => {
    const { context, els, sendCalls } = setupPopup(timetableResponse(), startOkResponse());
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: { id: 'u1', name: 'Sam' }, updatedAt: Date.now() };
    await settle();
    popup.openTimetableSelector();
    await settle();
    popup.onSelectEntry(popup.selectorBlocks[0]);
    assert.equal(els.get('startBtn').disabled, false);

    els.get('startBtn').click();
    await settle();

    const startCalls = sendCalls.filter((c) => c.action === 'start_session');
    assert.equal(startCalls.length, 1, 'exactly one start request');
    assert.equal(startCalls[0].timetable_entry_id, PHYSICS.id, 'sends the selected timetable entry ID');
    assert.equal(popup.state.lifecycleState, 'ACTIVE', 'session activated');
    assert(els.get('timetableSelector').classList.contains('hidden'), 'selector hidden while active');
    clearInterval(popup.timerInterval);
});

test('popup: duplicate Start clicks prevented', async () => {
    const { context, els, sendCalls } = setupPopup(timetableResponse(), startOkResponse());
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: null, updatedAt: Date.now() };
    await settle();
    popup.openTimetableSelector();
    await settle();
    popup.onSelectEntry(popup.selectorBlocks[0]);
    els.get('startBtn').click();
    els.get('startBtn').click();
    await settle();
    assert.equal(sendCalls.filter((c) => c.action === 'start_session').length, 1, 'no duplicate requests');
    clearInterval(popup.timerInterval);
});

test('popup: selection retained on start failure + error shown', async () => {
    const { context, els } = setupPopup(timetableResponse(), { success: false, error: 'Session already active' });
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: null, updatedAt: Date.now() };
    await settle();
    popup.openTimetableSelector();
    await settle();
    popup.onSelectEntry(popup.selectorBlocks[0]);
    els.get('startBtn').click();
    await settle();
    assert.equal(popup.selectorSelected && popup.selectorSelected.id, PHYSICS.id, 'selection retained after failure');
    assert.equal(popup.selectorStarting, false, 'no longer starting');
    assert.match(els.get('timetableSelectorError').textContent, /Session already active/);
    assert.equal(els.get('startBtn').disabled, false, 'start re-enabled for retry');
    clearInterval(popup.timerInterval);
});

test('popup: retry button re-opens the selector', async () => {
    const { context, els, sendCalls } = setupPopup({ success: false, error: 'network' });
    const popup = context.__popup;
    await settle();
    popup.openTimetableSelector();
    await settle();
    assert.equal(popup.selectorState, 'error:network');
    const before = sendCalls.length;
    els.get('retryTimetableBtn').click();
    await settle();
    assert.equal(sendCalls.length, before + 1);
    clearInterval(popup.timerInterval);
});

test('popup: formatCountdown formats remaining time as HH:MM:SS', async () => {
    const { context } = setupPopup({ success: true, hasTimetable: true, hasPlan: true, blocks: [PHYSICS], breaks: [], nextStudy: PHYSICS });
    const popup = context.__popup;
    assert.equal(popup.formatCountdown(2 * 3600 * 1000), '02:00:00');
    assert.equal(popup.formatCountdown(30 * 1000), '00:00:30');
    assert.equal(popup.formatCountdown(0), '00:00:00');
    assert.equal(popup.formatCountdown(90 * 60 * 1000), '01:30:00');
    clearInterval(popup.timerInterval);
});

test('popup: active session shows Current Work subject and HH:MM:SS countdown', async () => {
    const { context, els } = setupPopup({ success: true, hasTimetable: true, hasPlan: true, blocks: [PHYSICS], breaks: [], nextStudy: PHYSICS });
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: null, updatedAt: Date.now() };
    await settle();
    popup.state = {
        lifecycleState: 'ACTIVE',
        session: { active: true, backendSessionId: 'sess_1', startTime: Date.now() - 30000, blockedCount: 0, study: { entryId: 'block_physics_1', subject: 'Physics', durationMinutes: 90 } }
    };
    popup.render();

    assert.equal(els.get('currentWork').textContent, 'Current Work: Physics');
    const parts = els.get('timer').textContent.split(':').map(Number);
    assert.equal(parts.length, 3, 'timer is HH:MM:SS');
    const total = parts[0] * 3600 + parts[1] * 60 + parts[2];
    assert.ok(total >= 80 * 60 && total <= 90 * 60, `expected ~90min remaining, got ${els.get('timer').textContent}`);
    clearInterval(popup.timerInterval);
});

test('popup: active session without study data shows no fabricated values', async () => {
    const { context, els } = setupPopup({ success: true, hasTimetable: true, hasPlan: true, blocks: [PHYSICS], breaks: [], nextStudy: PHYSICS });
    const popup = context.__popup;
    popup.auth = { status: 'authenticated', onboardingComplete: true, user: null, updatedAt: Date.now() };
    await settle();
    popup.state = { lifecycleState: 'ACTIVE', session: { active: true, backendSessionId: 'sess_1', startTime: Date.now() - 30000, blockedCount: 0, study: null } };
    popup.render();

    assert.equal(els.get('currentWork').textContent, '');
    const parts = els.get('timer').textContent.split(':').map(Number);
    assert.equal(parts.length, 2, 'falls back to MM:SS elapsed when no study/duration data');
    assert.ok(parts[0] * 60 + parts[1] >= 0);
    clearInterval(popup.timerInterval);
});
