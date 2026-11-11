/**
 * Test harness for Layer 2 enforcement.
 * Loads the REAL background_simple.js inside a VM with a mocked chrome API.
 *
 * chrome.storage.session is backed by an in-memory "disk" object owned by the
 * test, so a service-worker restart can be simulated by discarding the VM
 * context and re-running the script against the same store.
 */
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const EXT = path.join(__dirname, '..');
const BACKGROUND_SRC = fs.readFileSync(path.join(EXT, 'background_simple.js'), 'utf8');
const YOUTUBE_SRC = fs.readFileSync(path.join(EXT, 'youtube_utils.js'), 'utf8');

/** chrome.storage.session store that outlives a service worker. */
function createPersistentStore() {
    return { data: {} };
}

function createChromeMock(store) {
    const calls = { update: [], remove: [], notifications: [] };
    const tabs = new Map();
    const listeners = { onUpdated: [], onActivated: [], onCreated: [], onRemoved: [] };

    const chrome = {
        tabs: {
            get: async (id) => {
                if (!tabs.has(id)) throw new Error(`No tab with id ${id}`);
                return tabs.get(id);
            },
            update: async (id, props) => {
                calls.update.push({ id, ...props });
                if (props.url && tabs.has(id)) tabs.set(id, { ...tabs.get(id), url: props.url });
                return { id, ...props };
            },
            remove: async (id) => {
                calls.remove.push(id);
                tabs.delete(id);
            },
            query: async () => [],
            onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
            onActivated: { addListener: (fn) => listeners.onActivated.push(fn) },
            onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
            onRemoved: { addListener: (fn) => listeners.onRemoved.push(fn) },
        },
        runtime: {
            onMessage: { addListener: () => {} },
            getURL: (p) => 'chrome-extension://mock/' + p,
            lastError: null,
        },
        notifications: {
            create: (id, options, cb) => {
                calls.notifications.push({ id, options });
                if (cb) cb(id);
            },
        },
        action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
        scripting: { executeScript: async () => [{}] },
        storage: {
            session: {
                get: async (keys) => {
                    const out = {};
                    const list = Array.isArray(keys) ? keys : [keys];
                    for (const k of list) if (k in store.data) out[k] = JSON.parse(JSON.stringify(store.data[k]));
                    return out;
                },
                set: async (obj) => {
                    if (store.failWrites) throw new Error('Simulated storage.session write failure');
                    for (const [k, v] of Object.entries(obj)) store.data[k] = JSON.parse(JSON.stringify(v));
                },
                remove: async (keys) => {
                    const list = Array.isArray(keys) ? keys : [keys];
                    for (const k of list) delete store.data[k];
                },
            },
            local: { get: async () => ({}), set: async () => {} },
        },
    };
    return { chrome, calls, tabs, listeners };
}

/**
 * Boot a fresh "service worker": new VM context, same persistent store.
 * `backendResults` maps videoId -> classification ("EDUCATION_WORK" | "DISTRACTION" | "ERROR").
 */
async function bootWorker(store, backendResults, opts = {}) {
    const { chrome, calls, tabs, listeners } = createChromeMock(store);
    const reported = [];
    const logs = [];
    const sandbox = {
        chrome,
        console: {
            log: (...a) => logs.push(a.join(' ')),
            warn: () => {},
            error: (...a) => logs.push('ERR ' + a.join(' ')),
        },
        // Backend classifier endpoint + diagnostic endpoint
        fetch: async (url, init) => {
            if (String(url).includes('/analyze/youtube')) {
                const body = JSON.parse(init.body);
                const classification = backendResults[body.video_id] || 'ERROR';
                if (opts.classifierDelay) await opts.classifierDelay(body.video_id);
                return { ok: true, json: async () => ({ classification, video_id: body.video_id }) };
            }
            return { ok: true, json: async () => ({ success: true }) };
        },
        URL,
        Date,
        Map,
        Set,
        Promise,
        JSON,
        Math,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        AbortController,
        importScripts: () => {},
        globalThis: null,
    };
    sandbox.globalThis = sandbox;
    // Expose the monitor instance so tests can inspect real state.
    const patched = BACKGROUND_SRC.replace(
        'new WorkSpaceMonitor();',
        'globalThis.__monitor = new WorkSpaceMonitor();'
    );
    vm.createContext(sandbox);
    vm.runInContext(YOUTUBE_SRC, sandbox, { filename: 'youtube_utils.js' });
    vm.runInContext(patched, sandbox, { filename: 'background_simple.js' });

    const monitor = sandbox.__monitor;
    // Capture (but do not send) diagnostic events.
    monitor.reportLayer2Event = (e) => reported.push({ ...e });

    // Wait for init()'s restore/readiness work to settle enough for deterministic tests.
    await monitor.educationalRestoreTargetsReady;
    if (monitor.readinessPromise) {
        try { await monitor.readinessPromise; } catch (e) {}
    }
    await new Promise((r) => setTimeout(r, 0));
    // Layer 2 enforcement tests assume an already-active monitoring session.
    monitor.sessionActive = true;
    monitor.lifecycleState = 'ACTIVE';
    monitor.backendSessionId = monitor.backendSessionId || 'test-session';

    return {
        monitor,
        chrome,
        calls,
        tabs,
        listeners,
        reported,
        logs,
        /** Simulate the user opening/navigating a tab. */
        async navigate(tabId, url) {
            tabs.set(tabId, { ...(tabs.get(tabId) || {}), id: tabId, url });
            await monitor.handleTabChange(tabs.get(tabId));
        },
        /** Wait until an in-flight navigation has completed. */
        settle: () => new Promise((r) => setTimeout(r, 0)),
    };
}

module.exports = { bootWorker, createPersistentStore, EXT };
