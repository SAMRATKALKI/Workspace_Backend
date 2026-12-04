/* ============================================================
   WORKSPACE — Runtime Configuration (browser, no bundler)
   Non-secret runtime values only. Do NOT put Clerk secret keys here.

   Configuration sources (highest priority first):
   1. window.__WS_RUNTIME_CONFIG__ = { clerkPublishableKey, apiBaseUrl, ... }
   2. localStorage overrides for local development convenience:
      - ws_runtime_clerk_publishable_key
      - ws_runtime_api_base_url

   Publishable keys are safe for frontend use (Clerk). Secret keys are forbidden.
   ============================================================ */

const LS_CLERK_PK = 'ws_runtime_clerk_publishable_key';
const LS_API_BASE_URL = 'ws_runtime_api_base_url';

function safeLocalStorageGet(key) {
    try { return localStorage.getItem(key); } catch { return null; }
}

function readWindowConfig() {
    if (typeof window === 'undefined') return {};
    const cfg = window.__WS_RUNTIME_CONFIG__;
    return (cfg && typeof cfg === 'object') ? cfg : {};
}

export function getRuntimeConfig() {
    const win = readWindowConfig();
    const clerkPublishableKey = (win.clerkPublishableKey || win.CLERK_PUBLISHABLE_KEY || safeLocalStorageGet(LS_CLERK_PK) || '').trim();
    const apiBaseUrl = (win.apiBaseUrl || win.API_BASE_URL || safeLocalStorageGet(LS_API_BASE_URL) || '').trim();
    return Object.freeze({ clerkPublishableKey, apiBaseUrl });
}

export function hasClerkPublishableKey() {
    return !!getRuntimeConfig().clerkPublishableKey;
}

export function setLocalRuntimeOverrides({ clerkPublishableKey, apiBaseUrl } = {}) {
    try {
        if (typeof clerkPublishableKey === 'string') {
            const v = clerkPublishableKey.trim();
            if (v) localStorage.setItem(LS_CLERK_PK, v); else localStorage.removeItem(LS_CLERK_PK);
        }
        if (typeof apiBaseUrl === 'string') {
            const v = apiBaseUrl.trim();
            if (v) localStorage.setItem(LS_API_BASE_URL, v); else localStorage.removeItem(LS_API_BASE_URL);
        }
    } catch {
        // storage unavailable
    }
}
