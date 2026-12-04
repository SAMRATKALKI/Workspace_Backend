import assert from 'node:assert/strict';

const sessionStore = new Map([['ws_auth_state', 'legacy']]);
globalThis.window = {
  location: { hostname: 'localhost' },
  __WS_RUNTIME_CONFIG__: {},
  Clerk: null,
};
const local = new Map();
globalThis.localStorage = {
  getItem: (k) => (local.has(k) ? local.get(k) : null),
  setItem: (k, v) => local.set(k, String(v)),
  removeItem: (k) => local.delete(k),
};
globalThis.sessionStorage = {
  getItem: (k) => (sessionStore.has(k) ? sessionStore.get(k) : null),
  setItem: (k, v) => sessionStore.set(k, String(v)),
  removeItem: (k) => sessionStore.delete(k),
};
globalThis.document = {
  head: { appendChild: () => {} },
  createElement: () => ({ dataset: {}, addEventListener: () => {}, set src(v){ this._src=v; }, get src(){return this._src;} }),
  scripts: [],
  addEventListener: () => {},
};

const { getAccessToken } = await import('../client/modules/authentication/services/tokenProvider.js');
const { authState } = await import('../client/modules/authentication/state/authState.js');

// 1) No publishable key => unavailable, never attempts mock token
window.__WS_RUNTIME_CONFIG__ = {};
let r = await getAccessToken();
assert.equal(r.status, 'unavailable');

// 2) Auth state clears legacy ws_auth_state helper
assert.equal(sessionStorage.getItem('ws_auth_state'), 'legacy');
authState.clearLegacyAuthStorage();
assert.equal(sessionStorage.getItem('ws_auth_state'), null);

// 3) Signed-in Clerk session returns token
window.__WS_RUNTIME_CONFIG__ = { clerkPublishableKey: 'pk_test_YWJjZC5jbGVyay5hY2NvdW50cy5kZXYk' };
window.Clerk = {
  loaded: true,
  isSignedIn: true,
  session: { getToken: async () => 'real.jwt.token' },
};
r = await getAccessToken();
assert.equal(r.status, 'token');
assert.equal(r.token, 'real.jwt.token');

// 4) No session => none
window.Clerk = { loaded: true, isSignedIn: false, session: null };
r = await getAccessToken();
assert.equal(r.status, 'none');

// 5) Token retrieval failure => explicit error
window.Clerk = { loaded: true, isSignedIn: true, session: { getToken: async () => { throw new Error('boom'); } } };
r = await getAccessToken();
assert.equal(r.status, 'error');

console.log('tokenProvider tests passed');
