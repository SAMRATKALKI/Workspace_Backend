'use strict';
/**
 * Layer 1 test harness.
 * Boots the REAL browser-extension/background_simple.js in a Node VM with
 * controllable mocked Chrome APIs. Designed for deterministic Layer 1 tests
 * without modifying production code or existing Layer 2 harness/tests.
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT_ROOT = path.join(__dirname, '..', '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT_ROOT, 'background_simple.js'), 'utf8');
const YOUTUBE_SRC = fs.readFileSync(path.join(EXT_ROOT, 'youtube_utils.js'), 'utf8');

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function createChromeMock(options = {}) {
  const behavior = options.behavior || {};
  const calls = {
    tabs: { get: [], update: [], remove: [], query: [] },
    notifications: { create: [] },
    action: { setBadgeText: [], setBadgeBackgroundColor: [] },
    runtime: { sendMessage: [] },
    storage: { sessionGet: [], sessionSet: [], sessionRemove: [], localGet: [], localSet: [] },
  };
  const tabs = new Map(Object.entries(options.tabs || {}).map(([id, t]) => [Number(id), { ...t }]));
  const listeners = { onUpdated: [], onActivated: [], onCreated: [], onRemoved: [], onMessage: [] };
  const storageSession = { ...(options.sessionStore || {}) };
  const storageLocal = { ...(options.localStore || {}) };
  let notificationSeq = 0;

  const chrome = {
    tabs: {
      get: async (id) => {
        calls.tabs.get.push(id);
        if (behavior.tabsGet && behavior.tabsGet[id]) return behavior.tabsGet[id](id);
        if (behavior.tabsGetAll) return behavior.tabsGetAll(id);
        if (!tabs.has(id)) throw new Error(`No tab with id ${id}`);
        return { ...tabs.get(id) };
      },
      update: async (id, props) => {
        calls.tabs.update.push({ id, ...props });
        if (behavior.tabsUpdate && behavior.tabsUpdate[id]) return behavior.tabsUpdate[id](id, props);
        if (behavior.tabsUpdateAll) return behavior.tabsUpdateAll(id, props);
        if (tabs.has(id) && props && props.url) tabs.set(id, { ...tabs.get(id), url: props.url });
        return { id, ...props };
      },
      remove: async (id) => {
        calls.tabs.remove.push(id);
        if (behavior.tabsRemove && behavior.tabsRemove[id]) return behavior.tabsRemove[id](id);
        if (behavior.tabsRemoveAll) return behavior.tabsRemoveAll(id);
        tabs.delete(id);
      },
      query: async (queryInfo) => {
        calls.tabs.query.push(queryInfo);
        if (behavior.tabsQuery) return behavior.tabsQuery(queryInfo);
        return Array.from(tabs.values());
      },
      onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
      onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
      onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
      onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) },
    },
    runtime: {
      onMessage: { addListener: (fn) => listeners.onMessage.push(fn) },
      sendMessage: async (msg) => { calls.runtime.sendMessage.push(msg); return undefined; },
      getURL: (p) => `chrome-extension://test/${p}`,
      lastError: options.lastError || null,
    },
    notifications: {
      create: (id, opts, cb) => {
        const nid = (typeof id === 'string' ? id : `notif-${++notificationSeq}`);
        const optionsArg = (typeof id === 'string') ? opts : id;
        const callback = (typeof opts === 'function') ? opts : cb;
        calls.notifications.create.push({ id: nid, options: optionsArg });
        if (behavior.notificationsCreate) {
          return behavior.notificationsCreate(nid, optionsArg, callback);
        }
        if (callback) callback(nid);
        return nid;
      },
    },
    action: {
      setBadgeText: (details) => {
        calls.action.setBadgeText.push(details);
        if (behavior.setBadgeText) return behavior.setBadgeText(details);
      },
      setBadgeBackgroundColor: (details) => {
        calls.action.setBadgeBackgroundColor.push(details);
        if (behavior.setBadgeBackgroundColor) return behavior.setBadgeBackgroundColor(details);
      },
    },
    scripting: {
      executeScript: async (args) => {
        calls.scripting = calls.scripting || [];
        calls.scripting.push(args);
        return [{ result: {} }];
      },
    },
    storage: {
      session: {
        get: async (keys) => {
          calls.storage.sessionGet.push(keys);
          if (behavior.storageSessionGet) return behavior.storageSessionGet(keys);
          const out = {};
          const list = Array.isArray(keys) ? keys : (keys ? [keys] : Object.keys(storageSession));
          for (const k of list) if (k in storageSession) out[k] = JSON.parse(JSON.stringify(storageSession[k]));
          return out;
        },
        set: async (obj) => {
          calls.storage.sessionSet.push(obj);
          if (behavior.storageSessionSet) return behavior.storageSessionSet(obj);
          for (const [k, v] of Object.entries(obj || {})) storageSession[k] = JSON.parse(JSON.stringify(v));
        },
        remove: async (keys) => {
          calls.storage.sessionRemove.push(keys);
          if (behavior.storageSessionRemove) return behavior.storageSessionRemove(keys);
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) delete storageSession[k];
        },
      },
      local: {
        get: async (keys) => {
          calls.storage.localGet.push(keys);
          if (behavior.storageLocalGet) return behavior.storageLocalGet(keys);
          const out = {};
          const list = Array.isArray(keys) ? keys : (keys ? [keys] : Object.keys(storageLocal));
          for (const k of list) if (k in storageLocal) out[k] = JSON.parse(JSON.stringify(storageLocal[k]));
          return out;
        },
        set: async (obj) => {
          calls.storage.localSet.push(obj);
          if (behavior.storageLocalSet) return behavior.storageLocalSet(obj);
          for (const [k, v] of Object.entries(obj || {})) storageLocal[k] = JSON.parse(JSON.stringify(v));
        },
      },
    },
  };

  return { chrome, calls, tabs, listeners, storageSession, storageLocal };
}

function defaultFetch(url, init) {
  const u = String(url);
  if (u.includes('/health')) {
    return { ok: true, status: 200, json: async () => ({ status: 'ok' }), text: async () => '{"status":"ok"}' };
  }
  if (u.includes('/analyze/youtube')) {
    let videoId = 'unknown';
    try { videoId = JSON.parse(init && init.body || '{}').video_id || 'unknown'; } catch (e) {}
    return { ok: true, status: 200, json: async () => ({ classification: 'ERROR', video_id: videoId, error: 'stub' }), text: async () => '{}' };
  }
  if (u.includes('/debug/layer2/event')) {
    return { ok: true, status: 200, json: async () => ({ success: true }), text: async () => '{"success":true}' };
  }
  if (u.includes('/session/')) {
    return { ok: true, status: 200, json: async () => ({ data: { session: { id: 'stub-session' } } }), text: async () => '{}' };
  }
  return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
}

async function bootLayer1Worker(options = {}) {
  const chromeMock = createChromeMock(options);
  const fetchCalls = [];
  const fetchImpl = options.fetchImpl || (async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    return defaultFetch(url, init);
  });
  const logs = [];
  const sandbox = {
    chrome: chromeMock.chrome,
    console: {
      log: (...a) => logs.push(a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ')),
      warn: (...a) => logs.push('WARN ' + a.join(' ')),
      error: (...a) => logs.push('ERR ' + a.join(' ')),
    },
    fetch: fetchImpl,
    URL,
    Date,
    Map,
    Set,
    Promise,
    JSON,
    Math,
    Number,
    String,
    Object,
    Array,
    RegExp,
    Error,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    AbortController,
    importScripts: () => {},
    globalThis: null,
  };
  sandbox.globalThis = sandbox;
  const patched = BACKGROUND_SRC.replace('new WorkSpaceMonitor();', 'globalThis.__monitor = new WorkSpaceMonitor();');
  vm.createContext(sandbox);
  vm.runInContext(YOUTUBE_SRC, sandbox, { filename: 'youtube_utils.js' });
  vm.runInContext(patched, sandbox, { filename: 'background_simple.js' });

  const monitor = sandbox.__monitor;
  await monitor.educationalRestoreTargetsReady;
  if (monitor.readinessPromise) {
    try { await monitor.readinessPromise; } catch (e) { /* warmup may degrade in stub env; tests control state */ }
  }
  await Promise.resolve();

  if (options.activateSession !== false) {
    monitor.sessionActive = true;
    monitor.lifecycleState = 'ACTIVE';
    monitor.backendSessionId = monitor.backendSessionId || 'test-session';
  }
  if (options.resetState !== false) {
    monitor.blockedCount = 0;
    monitor.blockedSitesList = [];
    monitor.processingTabs.clear();
    monitor.previousAllowedPage.clear();
    monitor.previousUserActivity.clear();
    monitor.youtubeHomepageContext.clear();
    monitor.layer2State.clear();
  }
  fetchCalls.length = 0;

  return {
    monitor,
    chrome: chromeMock.chrome,
    calls: chromeMock.calls,
    tabs: chromeMock.tabs,
    listeners: chromeMock.listeners,
    storageSession: chromeMock.storageSession,
    storageLocal: chromeMock.storageLocal,
    fetchCalls,
    logs,
    async navigate(tabId, url) {
      const tab = { ...(chromeMock.tabs.get(tabId) || {}), id: tabId, url };
      chromeMock.tabs.set(tabId, tab);
      await monitor.handleTabChange(tab);
      return tab;
    },
  };
}

module.exports = { bootLayer1Worker, deferred, EXT_ROOT };
