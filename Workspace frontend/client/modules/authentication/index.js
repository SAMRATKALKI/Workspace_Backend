/* ============================================================
   AUTHENTICATION MODULE — Entry Point (Clerk-backed)
   Initializes Clerk, wires login/signup CTAs, reacts to auth state.
   ============================================================ */

import { openAuthModal, closeAuthModal } from './components/AuthModal.js';
import { authState } from './state/authState.js';
import { authService } from './services/authService.js';

let _initialized = false;
let _lastStatus = null;

export async function initAuth() {
    _injectStyles();
    _wireButtons();

    if (_initialized) return;
    _initialized = true;

    // React to auth changes (including Clerk session restore after refresh)
    authState.subscribe((state) => {
        const prev = _lastStatus;
        _lastStatus = state.status;

        if (state.status === 'authenticated') {
            // Close modal if open and navigate appropriately after sign-in/sign-up
            try { closeAuthModal(); } catch {}
            // Only auto-navigate on transition into authenticated to avoid loops
            if (prev !== 'authenticated') {
                _handlePostAuthNavigation(state).catch((err) => {
                    console.warn('[Auth] Post-auth navigation failed:', err?.message || err);
                });
            }
        }
    });

    // Initialize Clerk asynchronously (source of truth). Failures become explicit error state.
    try {
        await authService.initializeAuth();
    } catch (err) {
        // Explicit error state already set by authService; UI can surface config/init issues on demand
        console.warn('[Auth] Clerk initialization failed:', err?.message || err);
    }

    // Extension/web handoff helpers (query-param driven). Safe no-op if params absent.
    await _handleAuthQueryParams();
}

export function openAuthentication(view = 'signIn') {
    // If already authenticated, go to dashboard (or onboarding handled elsewhere)
    if (authState.isLoggedIn()) {
        const isSubfolder = window.location.pathname.includes('/pages/') || window.location.pathname.includes('/modules/');
        const prefix = isSubfolder ? '../../../' : '';
        window.location.href = `${prefix}modules/dashboard/pages/dashboard.html`;
        return;
    }
    openAuthModal({ initialView: view });
}

window.openAuthentication = openAuthentication;

async function _handlePostAuthNavigation(state) {
    // Backend-authoritative onboarding/profile routing (Phase 5).
    // Preserves Clerk auth behavior; only routing/status source changes.
    try {
        const { routeAfterAuthentication } = await import('../onboarding/services/onboardingRoutingService.js');
        await routeAfterAuthentication({ fromAuthTransition: true });
        return;
    } catch (err) {
        console.warn('[Auth] Backend profile routing failed, using safe fallback:', err?.message || err);
    }

    // Safe fallback: do not assume completion without backend confirmation.
    const isSubfolder = window.location.pathname.includes('/pages/') || window.location.pathname.includes('/modules/');
    const prefix = isSubfolder ? '../../../' : '';
    try {
        const { initOnboarding } = await import('../onboarding/index.js');
        initOnboarding(state.user || authState.getUser());
        return;
    } catch {}
    window.location.href = `${prefix}modules/dashboard/pages/dashboard.html`;
}

async function _handleAuthQueryParams() {
    let params;
    try {
        params = new URLSearchParams(window.location.search || '');
    } catch {
        return;
    }

    const action = (params.get('authAction') || '').trim();
    const mode = (params.get('auth') || '').trim();

    const cleanUrl = () => {
        try {
            const url = new URL(window.location.href);
            url.searchParams.delete('auth');
            url.searchParams.delete('authAction');
            window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
        } catch {}
    };

    if (action === 'signOut') {
        cleanUrl();
        try {
            if (authState.isLoggedIn()) {
                await authService.logout();
            }
        } catch (err) {
            console.warn('[Auth] Sign-out handoff failed:', err?.message || err);
        }
        // After sign-out, stay on a safe public page (landing) if possible.
        try {
            if (!window.location.pathname.endsWith('/client/index.html') && !window.location.pathname.endsWith('/client/')) {
                const isSubfolder = window.location.pathname.includes('/pages/') || window.location.pathname.includes('/modules/');
                const prefix = isSubfolder ? '../../../' : '';
                window.location.href = `${prefix}index.html`;
            }
        } catch {}
        return;
    }

    if (mode === 'signIn' || mode === 'signUp') {
        cleanUrl();
        // Open requested auth view (preserves existing modal behavior). If already authenticated,
        // openAuthentication will route appropriately.
        openAuthentication(mode);
    }
}

function _injectStyles() {
    if (document.getElementById('ws-auth-styles')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.id = 'ws-auth-styles';
    const isSubfolder = window.location.pathname.includes('/pages/') || window.location.pathname.includes('/modules/');
    const prefix = isSubfolder ? '../../../' : '';
    link.href = `${prefix}modules/authentication/styles/auth.css`;
    document.head.appendChild(link);
}

function _wireButtons() {
    if (document.body && document.body.dataset.wsAuthWired === 'true') return;
    if (document.body) document.body.dataset.wsAuthWired = 'true';

    const resolveMode = (el, fallback = 'signUp') => {
        const explicit = (el.getAttribute('data-auth-mode') || '').trim();
        if (explicit === 'signIn' || explicit === 'signUp') return explicit;
        const text = (el.textContent || '').trim().toLowerCase();
        if (text === 'log in' || text === 'login' || text === 'sign in') return 'signIn';
        return fallback;
    };

    const bind = (el, fallback) => {
        if (!el || el.dataset.wsAuthBound === 'true') return;
        el.dataset.wsAuthBound = 'true';
        el.addEventListener('click', (e) => {
            e.preventDefault();
            openAuthentication(resolveMode(el, fallback));
        });
    };

    const loginBtn = document.getElementById('loginBtn');
    if (loginBtn) bind(loginBtn, 'signIn');

    const ctaNav = document.getElementById('ctaNav');
    if (ctaNav) bind(ctaNav, 'signUp');

    document.querySelectorAll('[data-auth-trigger]').forEach(el => bind(el, 'signUp'));

    document.querySelectorAll('.mobile-link').forEach(link => {
        const text = (link.textContent || '').trim().toLowerCase();
        if (text === 'log in' || text === 'login' || text === 'sign in' || link.dataset.authMode) {
            bind(link, text.includes('sign up') ? 'signUp' : 'signIn');
        }
    });
}
