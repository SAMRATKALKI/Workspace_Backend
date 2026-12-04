/* ============================================================
   AUTHENTICATION — Clerk Auth Card
   Mounts Clerk <SignIn /> / <SignUp /> prebuilt components inside
   the existing auth modal shell (preserves modal/navigation).

   Issue 1B: removes obsolete mock welcome/toggle UI; Clerk UI only.
   Issue 2: switches Sign In/Sign Up inside same modal (no page nav).
   No mock credentials. Clerk owns credential handling and session.
   ============================================================ */

import { authService } from '../services/authService.js';
import { getRuntimeConfig } from '../../../app/config/envRuntimeBridge.js';

let _activeView = 'signIn'; // 'signIn' | 'signUp'
let _mountSeq = 0;

export function renderLoginCard(container, { onClose, initialView } = {}) {
    if (!container) return;
    if (initialView === 'signIn' || initialView === 'signUp') {
        _activeView = initialView;
    }

    if (container.dataset.wsClerkCard !== '1') {
        container.dataset.wsClerkCard = '1';
        container.innerHTML = _buildShell();
        container.addEventListener('click', (e) => _handleMountClick(e, container, { getOnClose: () => onClose }));
    }

    // Keep latest onClose for delegated handlers
    container.__wsAuthOnClose = onClose;

    const closeBtn = container.querySelector('#authCloseBtn');
    if (closeBtn && closeBtn.dataset.wsBound !== '1') {
        closeBtn.dataset.wsBound = '1';
        closeBtn.addEventListener('click', () => {
            const cb = container.__wsAuthOnClose;
            if (cb) cb();
        });
    }

    _renderActiveComponent(container);
}

function _buildShell() {
    return `
        <button class="auth-close" id="authCloseBtn" aria-label="Close authentication">&times;</button>
        <div id="authErrorBanner" class="auth-error-banner" style="display:none;margin:0 0 10px;"></div>
        <div id="clerkAuthMount" class="clerk-auth-mount" style="min-height:220px;"></div>
    `;
}

function _handleMountClick(e, container, { getOnClose } = {}) {
    const anchor = e.target && e.target.closest ? e.target.closest('a') : null;
    if (!anchor) return;

    // Ignore external/new-tab and non-toggle links (e.g. OAuth, help, legal)
    if (anchor.target && anchor.target !== '_self') return;

    const href = (anchor.getAttribute('href') || '').trim();
    const text = (anchor.textContent || '').trim().toLowerCase();
    const isHashOnly = href === '#' || href.startsWith('#');

    const wantsSignUp =
        /\bsign[\s-]?up\b/.test(text) ||
        /sign[\s_-]?up/i.test(href);
    const wantsSignIn =
        /\bsign[\s-]?in\b/.test(text) ||
        /sign[\s_-]?in/i.test(href);

    // Switch inside same modal for Clerk's internal sign in/up links
    if (wantsSignUp && _activeView !== 'signUp') {
        e.preventDefault();
        e.stopPropagation();
        _activeView = 'signUp';
        _renderActiveComponent(container);
        return;
    }
    if (wantsSignIn && _activeView !== 'signIn') {
        e.preventDefault();
        e.stopPropagation();
        _activeView = 'signIn';
        _renderActiveComponent(container);
        return;
    }

    // Prevent hash-only jumps inside modal
    if (isHashOnly && !wantsSignUp && !wantsSignIn) {
        e.preventDefault();
    }
}

async function _renderActiveComponent(container) {
    const mount = container.querySelector('#clerkAuthMount');
    const errorEl = container.querySelector('#authErrorBanner');
    if (!mount) return;

    const seq = ++_mountSeq;
    _showError(errorEl, '');
    mount.innerHTML = '<div class="auth-loading" style="padding:16px;">Loading authentication…</div>';

    const { clerkPublishableKey } = getRuntimeConfig();
    if (!clerkPublishableKey) {
        if (seq !== _mountSeq) return;
        mount.innerHTML = '';
        _showError(errorEl,
            'Clerk is not configured. Set window.__WS_RUNTIME_CONFIG__.clerkPublishableKey (publishable key only) or a local dev override, then reload.');
        return;
    }

    try {
        // Clear previous mount contents before remounting (prevents duplicate instances)
        mount.innerHTML = '';

        const appearance = {}; // keep Clerk defaults/styling
        const commonProps = {
            appearance,
            routing: 'virtual',
        };

        if (_activeView === 'signUp') {
            await authService.mountSignUp(mount, {
                ...commonProps,
                // Ensure internal "Sign in" can be handled within modal flow
                signInUrl: window.location.href,
            });
        } else {
            await authService.mountSignIn(mount, {
                ...commonProps,
                // Ensure internal "Sign up" can be handled within modal flow
                signUpUrl: window.location.href,
            });
        }

        // Stale render guard (rapid switching)
        if (seq !== _mountSeq) return;

        // Close modal automatically when auth becomes active
        const clerk = window.__WS_CLERK__ || null;
        const onClose = container.__wsAuthOnClose;
        if (clerk && clerk.isSignedIn && onClose) {
            onClose();
        }
    } catch (err) {
        if (seq !== _mountSeq) return;
        mount.innerHTML = '';
        _showError(errorEl, err?.message || 'Failed to initialize Clerk authentication.');
    }
}

function _showError(el, message) {
    if (!el) return;
    if (!message) {
        el.style.display = 'none';
        el.textContent = '';
        return;
    }
    el.style.display = 'block';
    el.textContent = message;
}
