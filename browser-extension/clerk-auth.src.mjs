import { createClerkClient } from '@clerk/chrome-extension/background';

const STORAGE_KEYS = {
  authState: 'wsExtensionAuthState',
  config: 'wsExtensionConfig',
};

const DEFAULTS = {
  publishableKey: 'pk_test_ZHJpdmVuLW9yeXgtODA2Ni5jbGVyay5hY2NvdW50cy5kZXYk',
  syncHost: 'http://localhost:3000',
  webBaseUrl: 'http://localhost:3000/client',
  backendBaseUrl: 'http://localhost:8000',
};

let clerk = null;
let initPromise = null;
let lastStateKey = null;

function safeJsonParse(v, fallback = null) {
  try { return JSON.parse(v); } catch { return fallback; }
}

async function getConfig() {
  try {
    const stored = await chrome.storage.local.get([STORAGE_KEYS.config]);
    const cfg = (stored && stored[STORAGE_KEYS.config]) || {};
    return { ...DEFAULTS, ...(cfg && typeof cfg === 'object' ? cfg : {}) };
  } catch {
    return { ...DEFAULTS };
  }
}

async function setConfig(partial) {
  const current = await getConfig();
  const next = { ...current, ...(partial || {}) };
  await chrome.storage.local.set({ [STORAGE_KEYS.config]: next });
  return next;
}

function normalizeAuthState(payload) {
  const base = {
    status: 'unauthenticated',
    onboardingComplete: false,
    user: null,
    updatedAt: Date.now(),
    source: 'clerk-sync-host',
  };
  if (!payload || payload.status !== 'authenticated') return base;
  return {
    ...base,
    status: 'authenticated',
    onboardingComplete: !!payload.onboardingComplete,
    user: payload.user || null,
    sessionId: payload.sessionId || null,
    updatedAt: Date.now(),
  };
}

async function broadcastAuthState(state) {
  const normalized = normalizeAuthState(state);
  const key = JSON.stringify({ status: normalized.status, onboardingComplete: normalized.onboardingComplete, sessionId: normalized.sessionId || null, userId: normalized.user?.id || null });
  if (key === lastStateKey) return normalized;
  lastStateKey = key;

  try { await chrome.storage.local.set({ [STORAGE_KEYS.authState]: normalized }); } catch {}
  try { chrome.runtime.sendMessage({ type: 'auth_state_update', auth: normalized }).catch(() => {}); } catch {}
  return normalized;
}

function deriveUser(clerkInstance) {
  const u = clerkInstance && clerkInstance.user;
  if (!u) return null;
  const email = u.primaryEmailAddress?.emailAddress || u.emailAddresses?.[0]?.emailAddress || null;
  const name = u.fullName || [u.firstName, u.lastName].filter(Boolean).join(' ') || email || null;
  return { id: u.id || null, email, name };
}

async function init() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    const cfg = await getConfig();
    if (!cfg.publishableKey) {
      await broadcastAuthState({ status: 'unauthenticated' });
      return null;
    }
    clerk = await createClerkClient({
      publishableKey: cfg.publishableKey,
      syncHost: cfg.syncHost,
      __experimental_syncHostListener: true,
    });

    try { await clerk.load({ standardBrowser: false }); } catch {}

    const publish = async () => {
      const session = clerk.session || null;
      const user = deriveUser(clerk);
      if (session && user) {
        // Onboarding completeness is resolved authoritatively by backend in later phases;
        // keep last known flag if present to avoid UI flicker, else false.
        let onboardingComplete = false;
        try {
          const stored = await chrome.storage.local.get([STORAGE_KEYS.authState]);
          const prev = stored && stored[STORAGE_KEYS.authState];
          if (prev && prev.status === 'authenticated' && prev.user?.id === user.id) {
            onboardingComplete = !!prev.onboardingComplete;
          }
        } catch {}
        await broadcastAuthState({ status: 'authenticated', onboardingComplete, user, sessionId: session.id || null });
      } else {
        await broadcastAuthState({ status: 'unauthenticated' });
      }
    };

    try { clerk.addListener(() => { publish().catch(() => {}); }); } catch {}
    await publish();
    return clerk;
  })().catch(async (err) => {
    initPromise = null;
    try { await broadcastAuthState({ status: 'unauthenticated' }); } catch {}
    throw err;
  });
  return initPromise;
}

async function getToken(options = {}) {
  const c = clerk || await init();
  if (!c || !c.session) return null;
  try {
    // Prefer fresh token; Clerk handles caching/refresh.
    const token = await c.session.getToken(options || {});
    return token || null;
  } catch {
    return null;
  }
}

async function getAuthSnapshot() {
  const c = clerk || await init().catch(() => null);
  if (!c || !c.session || !c.user) {
    return { authenticated: false, token: null, user: null, sessionId: null };
  }
  const token = await getToken();
  return {
    authenticated: true,
    token: token || null,
    user: deriveUser(c),
    sessionId: c.session.id || null,
  };
}

async function signOut() {
  const c = clerk || await init().catch(() => null);
  if (c && c.signOut) {
    try { await c.signOut(); } catch {}
  }
  await broadcastAuthState({ status: 'unauthenticated' });
}

function isClerkRequestUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return url.includes('.clerk.accounts.dev') || url.includes('.clerk.com') || url.includes('clerk.');
}

async function fetchWithAuth(input, initOpts = {}, opts = {}) {
  const url = typeof input === 'string' ? input : (input && input.url) || '';
  const headers = new Headers((initOpts && initOpts.headers) || (typeof input !== 'string' && input && input.headers) || undefined);

  // Never attach WorkSpace bearer tokens to Clerk endpoints.
  if (!isClerkRequestUrl(url)) {
    const token = await getToken().catch(() => null);
    if (token && !headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }
  }

  return fetch(input, { ...initOpts, headers });
}

globalThis.WorkSpaceClerkAuth = {
  STORAGE_KEYS,
  DEFAULTS,
  getConfig,
  setConfig,
  init,
  getToken,
  getAuthSnapshot,
  fetchWithAuth,
  signOut,
  broadcastAuthState,
};
