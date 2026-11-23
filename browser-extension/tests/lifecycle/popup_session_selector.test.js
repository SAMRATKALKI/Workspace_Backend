'use strict';
/**
 * Popup-flow tests for the Study Session selector (Part 1: Start Study Session).
 *
 * Runs the real popup_simple.js against a fake DOM + chrome mock and verifies:
 *  - "Start Session" opens the selector; the dropdown shows real timetable
 *    study blocks in a two-column layout (column 1: subject/work, column 2:
 *    scheduled time + duration).
 *  - Selecting a row is explicit: it marks the row as selected and does NOT
 *    send a backend start request.
 *  - The Confirm/Start action sends `start_study_session` with the selected
 *    entryId and is disabled until a block is selected.
 *  - A failed start returns the user to the selector keeping the selection.
 *  - Session start messages always carry the selected entryId.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const POPUP_SRC = fs.readFileSync(path.join(EXT_ROOT, 'popup_simple.js'), 'utf8');

const BLOCKS = [
  { id: 'block_physics_1', subject: 'Physics', scheduled_start: '10:00', scheduled_end: '11:30', duration_minutes: 90, completed: false },
  { id: 'block_chem_2', subject: 'Chemistry', scheduled_start: '12:00', scheduled_end: '13:30', duration_minutes: 90, completed: false },
];

const READY_STATE = { lifecycleState: 'READY', message: 'Ready to start', detail: '' };
const SELECTION_STATE = { lifecycleState: 'SESSION_SELECTION', message: 'Select a study session', detail: '' };
const ACTIVE_STATE = { lifecycleState: 'STUDY_ACTIVE', message: 'Study session active.', detail: 'Physics — 90 min' };
const AUTH_OK = { status: 'authenticated', onboardingComplete: true, user: { name: 'Tester' }, updatedAt: 1 };

function makeEl(id) {
  const el = {
    id,
    className: '',
    dataset: {},
    textContent: '',
    disabled: false,
    style: {},
    children: [],
    parentNode: null,
    _listeners: {},
    addEventListener(type, fn) { (el._listeners[type] ||= []).push(fn); },
    appendChild(child) { el.children.push(child); child.parentNode = el; return child; },
    closest(selector) {
      for (let n = el; n; n = n.parentNode) {
        const names = String(n.className || '').split(/\s+/).filter(Boolean);
        if (names.includes(selector.replace(/^\./, ''))) return n;
      }
      return null;
    },
    get innerHTML() { return ''; },
    set innerHTML(v) { el.children = []; },
  };
  el.classList = {
    _has(name) { return String(el.className || '').split(/\s+/).includes(name); },
    add(name) { if (!el.classList._has(name)) el.className = String(el.className || '') + (el.className ? ' ' : '') + name; },
    remove(name) { el.className = String(el.className || '').split(/\s+/).filter((n) => n && n !== name).join(' '); },
    toggle(name, force) { const present = el.classList._has(name); const next = force === undefined ? !present : force; next ? el.classList.add(name) : el.classList.remove(name); },
    contains(name) { return el.classList._has(name); },
  };
  return el;
}

const POPUP_IDS = [
  'view-loading', 'view-unauth', 'view-onboarding', 'view-complete', 'appPill', 'globalError',
  'openSignInBtn', 'openSignUpBtn', 'continueOnboardingBtn', 'signOutBtnIncomplete',
  'signOutBtnComplete', 'openDashboardBtn', 'openTimetableBtn', 'onboardingUser', 'completeUser',
  'status', 'substatus', 'detail', 'extensionStatus', 'sessionInfo', 'startBtn', 'backBtn',
  'stopBtn', 'timer', 'blockedList', 'lastBlocked', 'selectorInfo', 'selectorList',
  'selectorEmpty', 'studyInfo', 'studySubject', 'studyTimer', 'studyProgress', 'focusStatus',
  'breakInfo', 'breakTimer', 'breakStatus', 'transitionInfo', 'transitionSubject', 'transitionTimer',
];

function makeDocument() {
  const byId = new Map(POPUP_IDS.map((id) => [id, makeEl(id)]));
  return {
    getElementById: (id) => byId.get(id) || null,
    createElement: () => makeEl(),
    addEventListener: () => {}, // DOMContentLoaded hook is driven manually
  };
}

function makeChrome({ startResponse = { success: true, state: ACTIVE_STATE }, selectorResponse = null, selectorError = null } = {}) {
  const sentStarts = [];
  const sentMessages = [];
  const chrome = {
    runtime: {
      onMessage: { addListener: () => {} },
      storage: null,
      sendMessage: async (msg) => {
        sentMessages.push(msg);
        const action = msg && msg.action;
        if (action === 'get_auth_status') return { success: true, auth: AUTH_OK };
        if (action === 'get_status') return { success: true, state: READY_STATE, auth: AUTH_OK };
        if (action === 'open_session_selector') {
          if (selectorError) throw new Error(selectorError);
          return selectorResponse || { success: true, blocks: BLOCKS, nextStudy: BLOCKS[0], state: SELECTION_STATE };
        }
        if (action === 'start_study_session') { sentStarts.push(msg); return startResponse; }
        if (action === 'start_session') return { success: true, state: ACTIVE_STATE };
        return { success: true, state: READY_STATE };
      },
      getURL: (p) => `chrome-extension://test/${p}`,
    },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener: () => {} },
    },
    tabs: { create: async () => {}, query: async () => [], update: async () => {}, get: async () => ({ url: '' }) },
  };
  return { chrome, sentStarts, sentMessages };
}

async function boot(options = {}) {
  const { chrome, sentStarts, sentMessages } = makeChrome(options);
  const context = vm.createContext({
    document: makeDocument(),
    chrome,
    console,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
  });
  vm.runInContext(POPUP_SRC, context);
  const popup = vm.runInContext('globalThis.__popup = new PopupController();', context);
  await settle(50);
  return { popup, context, sentStarts, sentMessages };
}

function settle(ms = 30) { return new Promise((r) => setTimeout(r, ms)); }

function click(el) {
  // Bubble-style dispatch: listeners on the target and its ancestors.
  for (let n = el; n; n = n.parentNode) {
    for (const fn of n._listeners.click || []) fn({ target: el });
  }
}

test('popup: two-column selector with real timetable blocks; explicit select does not start', async () => {
  const { popup } = await boot();
  await popup.openSessionSelector();
  await settle(20);

  assert.equal(popup.state.lifecycleState, 'SESSION_SELECTION');
  assert.equal(popup.selectorBlocks.length, 2, 'popup received real timetable blocks');

  const list = popup.els.selectorList;
  assert.equal(list.children.length, 2, 'one row per study block');

  const option = list.children[0];
  assert.ok(option.className.split(/\s+/).includes('selector-option'));
  const subject = option.children[0];
  const time = option.children[1];
  assert.equal(subject.className, 'selector-col selector-col-subject');
  assert.equal(subject.textContent, 'Physics');
  assert.equal(time.className, 'selector-col selector-col-time');
  assert.ok(time.textContent.includes('10:00 AM'), `expected scheduled start in ${time.textContent}`);
  assert.ok(time.textContent.includes('11:30 AM'), `expected scheduled end in ${time.textContent}`);
  assert.ok(time.textContent.includes('90 min'), `expected duration in ${time.textContent}`);

  // Confirm/Start button: visible, disabled without selection ("Select a Study").
  assert.ok(!popup.els.startBtn.classList.contains('hidden'), 'Confirm button visible in selector view');
  assert.equal(popup.els.startBtn.disabled, true, 'Confirm disabled until a study block is selected');
  assert.equal(popup.els.startBtn.textContent, 'Select a Study');

  // Row click = explicit selection; must NOT create a backend session.
  click(option);
  await settle(10);
  assert.equal(popup.selectorSelectedId, 'block_physics_1', 'row is marked selected');
  const selectedOption = popup.els.selectorList.children.find((o) => o.dataset.entryId === 'block_physics_1');
  assert.ok(selectedOption && selectedOption.className.split(/\s+/).includes('selected'), 'selected row has .selected class');
  assert.equal(popup.els.startBtn.disabled, false, 'Confirm enabled after selection');
  assert.equal(popup.els.startBtn.textContent, 'Start Session');
  assert.ok(!popup.els.studyStartInFlight);
});

test('popup: confirm sends start_study_session with the selected entryId; session becomes active', async () => {
  const { popup, sentStarts } = await boot();
  await popup.openSessionSelector();
  await settle(20);

  click(popup.els.selectorList.children[0]);
  await settle(10);
  assert.equal(sentStarts.length, 0, 'selecting a row does not start the session');

  click(popup.els.startBtn);
  await settle(60);

  assert.equal(sentStarts.length, 1, 'one start request after confirm');
  assert.equal(sentStarts[0].action, 'start_study_session');
  assert.equal(sentStarts[0].entryId, 'block_physics_1', 'start request carries the selected entryId');
  assert.equal(popup.state.lifecycleState, 'STUDY_ACTIVE');
  assert.ok(popup.els.startBtn.classList.contains('hidden'), 'Start button hidden during STUDY_ACTIVE');
  assert.ok(!popup.els.studyInfo.classList.contains('hidden'), 'Study view shown after start');
});

test('popup: confirming without a valid selection is impossible', async () => {
  const { popup, sentStarts } = await boot();
  await popup.openSessionSelector();
  await settle(20);
  assert.equal(popup.selectorSelectedId, null);
  click(popup.els.startBtn);
  await settle(20);
  assert.equal(sentStarts.length, 0, 'no start request without selection');
});

test('popup: failed start keeps the selection and returns to the selector', async () => {
  const { popup, sentStarts } = await boot({
    startResponse: { success: false, error: 'Backend did not return a study session ID.' },
  });
  await popup.openSessionSelector();
  await settle(20);
  click(popup.els.selectorList.children[0]);
  await settle(10);
  click(popup.els.startBtn);
  await settle(60);

  assert.equal(sentStarts.length, 1, 'start request attempted');
  assert.equal(popup.state.lifecycleState, 'SESSION_SELECTION', 'returned to selector view on failure');
  assert.equal(popup.selectorSelectedId, 'block_physics_1', 'selection is kept after failure');
  assert.ok(!popup.els.startBtn.classList.contains('hidden'), 'selector still open after failure');
});

test('popup: empty successful timetable shows the legitimate empty state', async () => {
  const { popup } = await boot({ selectorResponse: { success: true, blocks: [], nextStudy: null, state: SELECTION_STATE } });
  await popup.openSessionSelector();
  await settle(20);

  assert.equal(popup.state.lifecycleState, 'SESSION_SELECTION');
  assert.equal(popup.selectorBlocks.length, 0, 'no blocks for an empty timetable');
  assert.equal(popup.els.selectorList.children.length, 0, 'no rows rendered');
  assert.equal(popup.els.selectorEmpty.classList.contains('hidden'), false, 'legitimate empty state is visible');
});

test('popup: failed timetable request shows a distinct error, not the empty state', async () => {
  const { popup, sentMessages } = await boot({
    selectorResponse: { success: false, error: 'You need to sign in to view your timetable.', state: READY_STATE },
  });
  await popup.openSessionSelector();
  await settle(20);

  assert.equal(popup.state.lifecycleState, 'READY', 'state unchanged on failure');
  assert.equal(popup.selectorBlocks.length, 0, 'no blocks on failure');
  assert.ok(String(popup.els.detail.textContent).includes('You need to sign in to view your timetable.'), 'error message is shown');
  assert.equal(popup.els.selectorEmpty.classList.contains('hidden'), true, 'empty state NOT shown for auth failure');

  const count = () => sentMessages.filter((m) => m && m.action === 'open_session_selector').length;
  const before = count();
  popup.handleStartBtnClick();
  await settle(30);
  assert.equal(count(), before + 1, 'retrying by clicking Start Session re-issues the timetable fetch');
});

test('popup: timetable fetch throwing shows an error, not the empty state', async () => {
  const { popup } = await boot({ selectorError: 'background unavailable' });
  await popup.openSessionSelector();
  await settle(20);

  assert.equal(popup.state.lifecycleState, 'READY', 'state unchanged on send failure');
  assert.ok(String(popup.els.detail.textContent).includes('background unavailable'), 'error message is shown');
  assert.equal(popup.els.selectorEmpty.classList.contains('hidden'), true, 'empty state NOT shown');
});
