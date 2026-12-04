/* ============================================================
   AUTHENTICATION — Auth Modal Component
   Full-screen modal overlay hosting the Clerk auth card.
   Handles: keyboard (Esc), backdrop click, open/close animation.
   ============================================================ */

import { renderLoginCard } from './LoginCard.js';

let _overlayEl = null;
let _cardEl = null;
let _isOpen = false;
let _onAuthChange = null;

export function openAuthModal(options = {}) {
    _ensureDOM(options);
    if (_isOpen) return;
    requestAnimationFrame(() => {
        _overlayEl.classList.add('active');
        _isOpen = true;
        document.body.style.overflow = 'hidden';
    });
}

export function closeAuthModal() {
    if (!_overlayEl || !_isOpen) return;
    _overlayEl.classList.remove('active');
    _isOpen = false;
    document.body.style.overflow = '';
}

function _ensureDOM(options = {}) {
    if (_overlayEl) {
        renderLoginCard(_cardEl, { onClose: closeAuthModal, ...options });
        return;
    }

    _overlayEl = document.createElement('div');
    _overlayEl.className = 'auth-overlay';
    _overlayEl.id = 'authOverlay';
    _overlayEl.setAttribute('role', 'dialog');
    _overlayEl.setAttribute('aria-modal', 'true');
    _overlayEl.setAttribute('aria-label', 'Sign in to WorkSpace');

    _cardEl = document.createElement('div');
    _cardEl.className = 'auth-card';
    _cardEl.id = 'authCard';

    _overlayEl.appendChild(_cardEl);
    document.body.appendChild(_overlayEl);

    renderLoginCard(_cardEl, { onClose: closeAuthModal, ...options });

    _overlayEl.addEventListener('click', (e) => {
        if (e.target === _overlayEl) closeAuthModal();
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && _isOpen) closeAuthModal();
    });
}
