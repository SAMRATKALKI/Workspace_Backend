'use strict';
/**
 * Popup session-state tests — Node VM tests against the real
 * `browser-extension/popup_simple.js` (PopupController) with a fake DOM.
 *
 * Covers the required popup states:
 *  - No session → READY TO START
 *  - Creation → STARTING SESSION
 *  - Recovery → RECOVERING (⏳ RECOVERING), start disabled
 *  - Session + enforcement confirmed → SESSION ACTIVE (✅ SESSION ACTIVE)
 *  - Backend unavailable → DEGRADED/ERROR states stay surfaced
 *
 * "Do not redesign the popup": labels for existing states are unchanged.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const POPUP_SRC = fs.readFileSync(path.join(EXT_ROOT, 'popup_simple.js'), 'utf8');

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
    toggle(name, force) {
      const present = el.classList._has(name);
      const next = force === undefined ? !present : force;
      if (next) el.classList.add(name); else el.classList.remove(name);
    },
    contains(name) { return el.classList._has(name); },
  };
  return el;
}

const POPUP_IDS = [
  'view-loading', 'view-unauth', 'view-onboarding', 'view-complete', 'appPill', 'globalError',
  'openSignInBtn', 'openSignUpBtn', 'continueOnboardingBtn', 'signOutBtnIncomplete', 'signOutBtnComplete',
  'openDashboardBtn', 'openTimetableBtn', 'onboardingUser', 'completeUser', 'status', 'substatus',
  'detail', 'extensionStatus', 'sessionInfo', 'startBtn', 'backBtn', 'stopBtn', 'timer', 'currentWork',
  'blockedList', 'lastBlocked', 'timetableSelector', 'timetableSelectorState', 'timetableSelectorList',
  'timetableSelectorError', 'timetableSelectorRetry', 'retryTimetableBtn',
];

function makeDocument() {
  const byId = new Map(POPUP_IDS.map((id) => [id, makeEl(id)]));
  const domListeners = [];
  return {
    getElementById: (id) => byId.get(id) || null,
    createElement: () => makeEl(),
    addEventListener: (type, fn) => {
      if (type === 'DOMContentLoaded') domListeners.push(fn);
    },
    __domListeners: domListeners,
  };
}

function makeChrome() {
  return {
    runtime: {
      onMessage: { addListener: () => {} },
      sendMessage: async () => ({ success: true, state: null, auth: null }),
      getURL: (p) => `chrome-extension://test/${p}`,
    },
    storage: {
      local: {
        get: async () => ({}),
        set: async () => {},
        remove: async () => {},
      },
      onChanged: { addListener: () => {} },
    },
  };
}

async function bootPopup() {
  const document = makeDocument();
  const chrome = makeChrome();
  const context = vm.createContext({
    document,
    chrome,
    console,
    setTimeout,
    clearTimeout,
    // Popup renders on an interval; tests assert state directly.
    setInterval: () => 0,
    clearInterval: () => {},
  });
  const patched = POPUP_SRC.replace('new PopupController();', 'globalThis.__popup = new PopupController();');
  vm.runInContext(patched, context);
  // Drive the DOMContentLoaded hook that constructs the popup controller.
  for (const fn of document.__domListeners) fn();
  const popup = context.__popup;
  await new Promise((r) => setTimeout(r, 20));
  popup.auth = { status: 'authenticated', onboardingComplete: true, user: { name: 'Tester' }, updatedAt: Date.now() };
  popup.render();
  return { popup, document };
}

const AUTH_OK = { status: 'authenticated', onboardingComplete: true, user: { name: 'Tester' }, updatedAt: 1 };

test('popup: session-state label mapping (no session → READY TO START)', async () => {
  const { popup, document } = await bootPopup();
  popup.auth = AUTH_OK;
  popup.state = { lifecycleState: 'READY', message: 'Ready to start', detail: '' };
  popup.render();
  assert.equal(document.getElementById('status').textContent, '✅ READY TO START');
  assert.equal(popup.getStartDisabled(), false);
});

test('popup: creation → STARTING SESSION', async () => {
  const { popup, document } = await bootPopup();
  popup.auth = AUTH_OK;
  popup.state = { lifecycleState: 'STARTING', message: 'Starting session…', detail: '' };
  popup.render();
  assert.equal(document.getElementById('status').textContent, '⏳ STARTING SESSION');
  assert.equal(popup.getStartDisabled(), true);
});

test('popup: recovery → RECOVERING, start disabled (never READY while unreconciled)', async () => {
  const { popup, document } = await bootPopup();
  popup.auth = AUTH_OK;
  popup.state = { lifecycleState: 'RECOVERING', message: 'Recovering session…', detail: 'Restoring session state.' };
  popup.render();
  assert.equal(document.getElementById('status').textContent, '⏳ RECOVERING');
  assert.equal(document.getElementById('status').className, 'status preparing');
  assert.equal(popup.getStartDisabled(), true, 'start must be disabled during recovery');
  assert.equal(document.getElementById('startBtn').disabled, true);
  // Session info stays hidden while recovering.
  assert.equal(document.getElementById('sessionInfo').style.display, 'none');
});

test('popup: session + enforcement confirmed → SESSION ACTIVE', async () => {
  const { popup, document } = await bootPopup();
  popup.auth = AUTH_OK;
  popup.state = {
    lifecycleState: 'ACTIVE',
    message: 'Session active.',
    detail: '',
    session: { active: true, backendSessionId: 'session_x', startTime: Date.now(), blockedCount: 0, study: null },
  };
  popup.render();
  assert.equal(document.getElementById('status').textContent, '✅ SESSION ACTIVE');
  assert.equal(document.getElementById('sessionInfo').style.display, 'block');
});

test('popup: backend unavailable → DEGRADED/ERROR surfaced', async () => {
  const { popup, document } = await bootPopup();
  popup.auth = AUTH_OK;
  popup.state = { lifecycleState: 'DEGRADED', message: 'System not ready.', detail: 'Dependencies are unavailable.' };
  popup.render();
  assert.equal(document.getElementById('status').textContent, '⚠️ SYSTEM NOT READY');
  popup.state = { lifecycleState: 'ERROR', message: 'Session recovery failed.', detail: 'Could not verify the backend session: HTTP 500' };
  popup.render();
  assert.equal(document.getElementById('status').textContent, '⚠️ ERROR');
});
