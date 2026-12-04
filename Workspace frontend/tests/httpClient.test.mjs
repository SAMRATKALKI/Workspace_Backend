import assert from 'node:assert/strict';

// Minimal browser-like globals for module evaluation
globalThis.window = {
  location: { hostname: 'localhost' },
  __WS_RUNTIME_CONFIG__: { apiBaseUrl: 'http://localhost:8000' },
  Clerk: null,
};
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};
globalThis.sessionStorage = {
  getItem: (k) => null,
  setItem: () => {},
  removeItem: () => {},
};
globalThis.document = {
  head: { appendChild: () => {} },
  createElement: () => ({ dataset: {}, addEventListener: () => {} }),
  scripts: [],
  addEventListener: () => {},
};

let lastFetch = null;
globalThis.fetch = async (url, init = {}) => {
  lastFetch = { url, init };
  return {
    ok: true,
    status: 200,
    headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => ({ success: true }),
    text: async () => '{"success":true}',
  };
};

// Provide AbortController/DOMException if missing (Node 18+ has them)
if (!globalThis.DOMException) {
  globalThis.DOMException = class DOMException extends Error { constructor(msg, name){ super(msg); this.name = name || 'DOMException'; } };
}

const { request, ApiError } = await import('../client/shared/api/httpClient.js');
const tokenProvider = await import('../client/modules/authentication/services/tokenProvider.js');

// Monkey-patch token provider behavior by stubbing Clerk/session via window + module state expectations
// Case 1: public request sends no Authorization
await request({ path: '/health', mode: 'public' });
assert.ok(lastFetch, 'fetch should be called');
assert.equal(lastFetch.init.headers.Authorization, undefined);

// Case 2: authenticated request requires token when unavailable/unconfigured
store.delete('ws_runtime_clerk_publishable_key');
window.__WS_RUNTIME_CONFIG__ = { apiBaseUrl: 'http://localhost:8000' }; // no clerk key
let err;
try {
  await request({ path: '/session/start', method: 'POST', mode: 'authenticated', body: { subject: 'x' } });
} catch (e) { err = e; }
assert.ok(err instanceof ApiError, 'expected ApiError');
assert.ok(['AUTH_UNAVAILABLE','UNAUTHENTICATED','AUTH_INITIALIZING','AUTH_TOKEN_ERROR','CONFIG_ERROR'].includes(err.category), `unexpected category ${err.category}`);

// Case 3: guest request never attaches Authorization
err = null;
lastFetch = null;
await request({ path: '/session/start', method: 'POST', mode: 'guest', body: { subject: 'x' } });
assert.equal(lastFetch.init.headers.Authorization, undefined);

// Case 4: invalid/missing auth must not downgrade to guest (mode remains authenticated)
try {
  await request({ path: '/session/focus/current', mode: 'authenticated' });
} catch (e) { err = e; }
assert.ok(err, 'authenticated request without token must fail');
assert.notEqual(err.category, 'GUEST_FALLBACK');

console.log('httpClient tests passed');
