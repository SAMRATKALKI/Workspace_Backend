/* ============================================================
   AUTHENTICATION — Clerk Browser SDK Loader/Initializer
   Uses ClerkJS browser script-tag/CDN integration (no bundler).
   Official refs: Clerk JavaScript quickstart & Clerk/Session objects.

   - Loads @clerk/ui and @clerk/clerk-js from Clerk Frontend API domain
     derived from publishable key (as per Clerk quickstart).
   - Initializes once and exposes the global Clerk instance.
   - Does not persist JWTs; Clerk manages session state.
   ============================================================ */

import { getRuntimeConfig } from '../../../app/config/envRuntimeBridge.js';

let _initPromise = null;
let _initState = 'idle'; // idle | loading | ready | error | unconfigured
let _initError = null;

function _setState(state, error = null) {
    _initState = state;
    _initError = error || null;
}

export function getClerkInitState() {
    return { state: _initState, error: _initError };
}

function _deriveFrontendApiDomain(publishableKey) {
    // Clerk publishable keys encode the frontend API domain in the third segment (base64).
    // Mirrors official quickstart pattern: atob(publishableKey.split('_')[2]).slice(0, -1)
    try {
        const parts = String(publishableKey || '').split('_');
        if (parts.length < 3 || !parts[2]) return null;
        // Add padding if needed for atob
        let b64 = parts[2].replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64.length % 4;
        if (pad) b64 += '='.repeat(4 - pad);
        const decoded = atob(b64);
        const domain = decoded.replace(/\$+$/, '').replace(/\/+$/, '').trim();
        return domain || null;
    } catch {
        return null;
    }
}

function _loadScript(src, attrs = {}) {
    return new Promise((resolve, reject) => {
        // Reuse existing script if already present with same src
        const existing = Array.from(document.scripts || []).find(s => s.src === src);
        if (existing) {
            if (existing.dataset && existing.dataset.wsLoaded === '1') return resolve(existing);
            // If present but not marked, wait for load/error
            existing.addEventListener('load', () => resolve(existing), { once: true });
            existing.addEventListener('error', () => reject(new Error(`Failed to load script: ${src}`)), { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.defer = attrs.defer !== false;
        script.crossOrigin = attrs.crossOrigin || 'anonymous';
        script.type = attrs.type || 'text/javascript';
        Object.entries(attrs.data || {}).forEach(([k, v]) => { script.dataset[k] = String(v); });
        script.onload = () => { script.dataset.wsLoaded = '1'; resolve(script); };
        script.onerror = () => reject(new Error(`Failed to load script: ${src}`));
        document.head.appendChild(script);
    });
}

async function _loadClerkScripts(publishableKey) {
    const domain = _deriveFrontendApiDomain(publishableKey);
    if (!domain) throw new Error('Invalid Clerk publishable key (unable to derive Frontend API domain).');

    // Load UI bundle first, then clerk-js (per Clerk quickstart/script-tag docs)
    await _loadScript(`https://${domain}/npm/@clerk/ui@1/dist/ui.browser.js`, { defer: true });
    await _loadScript(`https://${domain}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`, {
        defer: true,
        data: { clerkPublishableKey: publishableKey }
    });

    return domain;
}

export async function initClerk(options = {}) {
    if (typeof window !== 'undefined' && window.Clerk && window.Clerk.loaded) {
        _setState('ready');
        return window.Clerk;
    }
    if (_initPromise) return _initPromise;

    _initPromise = (async () => {
        const { clerkPublishableKey } = getRuntimeConfig();
        if (!clerkPublishableKey) {
            const err = new Error('Clerk publishable key is not configured.');
            _setState('unconfigured', err);
            throw err;
        }

        _setState('loading');
        try {
            await _loadClerkScripts(clerkPublishableKey);

            const ClerkGlobal = window.Clerk;
            if (!ClerkGlobal) {
                throw new Error('Clerk SDK loaded but window.Clerk is unavailable.');
            }

            // Avoid duplicate load() calls
            if (!ClerkGlobal.loaded) {
                const loadOpts = { ...(options.loadOptions || {}) };
                if (window.__internal_ClerkUICtor && !loadOpts.ui) {
                    loadOpts.ui = { ClerkUI: window.__internal_ClerkUICtor };
                }
                await ClerkGlobal.load(loadOpts);
            }

            _setState('ready');
            return ClerkGlobal;
        } catch (err) {
            _setState('error', err);
            throw err;
        } finally {
            // Keep promise cached for success; allow retry on failure by clearing
            if (_initState === 'error' || _initState === 'unconfigured') {
                _initPromise = null;
            }
        }
    })();

    return _initPromise;
}

export function getClerk() {
    if (typeof window !== 'undefined' && window.Clerk) return window.Clerk;
    return null;
}

export function isClerkReady() {
    const c = getClerk();
    return !!(c && c.loaded);
}
