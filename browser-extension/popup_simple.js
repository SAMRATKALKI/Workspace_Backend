// WorkSpace extension popup — command center + focus session controls
// Preserves existing Layer 1/2 session/lifecycle behavior via background messages.

const DEFAULT_WEB_BASE_URL = 'http://localhost:3000/client';
const STORAGE_KEYS = {
  webBaseUrl: 'wsWebBaseUrl',
  authState: 'wsExtensionAuthState' // { status: 'unauthenticated'|'authenticated', onboardingComplete: boolean, user?: {...}, updatedAt }
};

class PopupController {
  constructor() {
    this.state = {
      lifecycleState: 'PREPARING',
      message: 'Initializing background systems.',
      detail: '',
      readiness: null,
      session: { active: false, backendSessionId: null, startTime: null, blockedCount: 0 }
    };
    this.auth = { status: 'loading', onboardingComplete: false, user: null };
    this.webBaseUrl = DEFAULT_WEB_BASE_URL;
    this.lastBlocked = null;
    this.timerInterval = null;
    this.init();
  }

  async init() {
    this.cacheEls();
    this.bindEvents();
    this.listenForUpdates();
    this.render(); // show loading/initial state immediately
    this.timerInterval = setInterval(() => this.render(), 1000);

    // Load in parallel with safety timeouts so popup never gets stuck on loading screen.
    await Promise.allSettled([
      this.withTimeout(this.loadConfigAndAuth(), 1200, 'auth-timeout'),
      this.withTimeout(this.refreshStatus(), 1500, 'status-timeout'),
    ]);

    if (this.auth && this.auth.status === 'loading') {
      this.auth = { status: 'unauthenticated', onboardingComplete: false, user: null };
    }
    this.render();
  }

  async withTimeout(promise, ms, label) {
    let timeoutId;
    try {
      return await Promise.race([
        promise,
        new Promise((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error(label || 'timeout')), ms);
        })
      ]);
    } catch {
      return null;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  cacheEls() {
    this.els = {
      views: {
        loading: document.getElementById('view-loading'),
        unauth: document.getElementById('view-unauth'),
        onboarding: document.getElementById('view-onboarding'),
        complete: document.getElementById('view-complete')
      },
      appPill: document.getElementById('appPill'),
      globalError: document.getElementById('globalError'),
      openSignInBtn: document.getElementById('openSignInBtn'),
      openSignUpBtn: document.getElementById('openSignUpBtn'),
      continueOnboardingBtn: document.getElementById('continueOnboardingBtn'),
      signOutBtnIncomplete: document.getElementById('signOutBtnIncomplete'),
      signOutBtnComplete: document.getElementById('signOutBtnComplete'),
      openDashboardBtn: document.getElementById('openDashboardBtn'),
      openTimetableBtn: document.getElementById('openTimetableBtn'),
      onboardingUser: document.getElementById('onboardingUser'),
      completeUser: document.getElementById('completeUser'),
      status: document.getElementById('status'),
      substatus: document.getElementById('substatus'),
      detail: document.getElementById('detail'),
      extensionStatus: document.getElementById('extensionStatus'),
      sessionInfo: document.getElementById('sessionInfo'),
      startBtn: document.getElementById('startBtn'),
      stopBtn: document.getElementById('stopBtn'),
      timer: document.getElementById('timer'),
      blockedList: document.getElementById('blockedList'),
      lastBlocked: document.getElementById('lastBlocked')
    };
  }

  bindEvents() {
    const on = (el, fn) => { if (el) el.addEventListener('click', fn); };
    on(this.els.openSignInBtn, () => this.openWebAuth('signIn'));
    on(this.els.openSignUpBtn, () => this.openWebAuth('signUp'));
    on(this.els.continueOnboardingBtn, () => this.openWebPage('/modules/onboarding/pages/onboarding.html', { fallback: '/' }));
    on(this.els.openDashboardBtn, () => this.openWebPage('/modules/dashboard/pages/dashboard.html'));
    on(this.els.openTimetableBtn, () => this.openWebPage('/modules/timetable/pages/timetable.html'));
    on(this.els.signOutBtnIncomplete, () => this.signOut());
    on(this.els.signOutBtnComplete, () => this.signOut());
    on(this.els.startBtn, () => this.startSession());
    on(this.els.stopBtn, () => this.stopSession());
  }

  listenForUpdates() {
    chrome.runtime.onMessage.addListener((message) => {
      if (!message) return;
      if (message.type === 'state_update' && message.state) {
        this.state = message.state;
        this.render();
      } else if (message.type === 'tab_blocked') {
        this.lastBlocked = { hostname: message.hostname, timestamp: Date.now(), blockedCount: message.blockedCount };
        this.render();
      } else if (message.type === 'auth_state_update' && message.auth) {
        this.mergeAuth(message.auth);
        this.render();
      }
    });

    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes[STORAGE_KEYS.authState]) {
          this.mergeAuth(changes[STORAGE_KEYS.authState].newValue);
          this.render();
        }
        if (changes[STORAGE_KEYS.webBaseUrl]) {
          const v = changes[STORAGE_KEYS.webBaseUrl].newValue;
          if (typeof v === 'string' && v.trim()) this.webBaseUrl = v.replace(/\/+$/, '');
        }
      });
    } catch {}
  }

  normalizeAuth(raw) {
    if (!raw || typeof raw !== 'object') return { status: 'unauthenticated', onboardingComplete: false, user: null };
    const updatedAt = Number(raw.updatedAt || 0) || Date.now();
    if (raw.status === 'authenticated') {
      return {
        status: 'authenticated',
        onboardingComplete: !!raw.onboardingComplete,
        user: raw.user || null,
        updatedAt,
      };
    }
    if (raw.status === 'loading') return { status: 'loading', onboardingComplete: false, user: null, updatedAt };
    return { status: 'unauthenticated', onboardingComplete: false, user: null, updatedAt };
  }

  mergeAuth(nextRaw) {
    const next = this.normalizeAuth(nextRaw);
    const prev = this.normalizeAuth(this.auth);

    // Never overwrite a known authenticated state with loading.
    if (next.status === 'loading' && prev.status === 'authenticated') return;

    // Prefer newer authenticated state; avoid regressing authenticated -> unauthenticated from older snapshots.
    if (prev.status === 'authenticated' && next.status === 'unauthenticated') {
      const prevTs = Number(prev.updatedAt || 0);
      const nextTs = Number(next.updatedAt || 0);
      if (!nextTs || nextTs < prevTs) return;
    }

    this.auth = next;
  }

  async loadConfigAndAuth() {
    // 1) Fast local read for immediate UI decision.
    try {
      const stored = await chrome.storage.local.get([STORAGE_KEYS.webBaseUrl, STORAGE_KEYS.authState]);
      if (stored && typeof stored[STORAGE_KEYS.webBaseUrl] === 'string' && stored[STORAGE_KEYS.webBaseUrl].trim()) {
        this.webBaseUrl = stored[STORAGE_KEYS.webBaseUrl].replace(/\/+$/, '');
      }
      if (stored && stored[STORAGE_KEYS.authState]) {
        this.mergeAuth(stored[STORAGE_KEYS.authState]);
      }
    } catch {}

    // 2) Best-effort background sync (bounded) — never block popup.
    try {
      const resp = await this.withTimeout(chrome.runtime.sendMessage({ action: 'get_auth_status' }), 1500, 'auth-status-timeout');
      if (resp && resp.auth) this.mergeAuth(resp.auth);
    } catch {}

    // 3) Final fallback: show unauthenticated entry instead of infinite loading.
    if (!this.auth || this.auth.status === 'loading') {
      this.mergeAuth({ status: 'unauthenticated', onboardingComplete: false, user: null, updatedAt: Date.now() });
    }
  }

  async setAuthState(next) {
    this.auth = this.normalizeAuth(next);
    try { await chrome.storage.local.set({ [STORAGE_KEYS.authState]: this.auth }); } catch {}
    this.render();
  }

  getWebUrl(pathOrUrl = '/', params = {}) {
    if (/^https?:\/\//i.test(pathOrUrl)) {
      const u = new URL(pathOrUrl);
      Object.entries(params).forEach(([k, v]) => { if (v != null) u.searchParams.set(k, String(v)); });
      return u.toString();
    }
    const base = this.webBaseUrl.replace(/\/+$/, '');
    const path = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    const u = new URL(base + path);
    Object.entries(params).forEach(([k, v]) => { if (v != null) u.searchParams.set(k, String(v)); });
    return u.toString();
  }

  async openWebAuth(mode) {
    // Open existing WorkSpace web app auth entry (Clerk-supported secure flow via web; Sync Host syncs state to extension).
    const url = this.getWebUrl('/', { auth: mode === 'signIn' ? 'signIn' : 'signUp' });
    await chrome.tabs.create({ url });
  }

  async openWebPage(path, opts = {}) {
    const url = this.getWebUrl(path);
    try {
      await chrome.tabs.create({ url });
    } catch {
      if (opts.fallback) await chrome.tabs.create({ url: this.getWebUrl(opts.fallback) });
    }
  }

  async signOut() {
    // Clear extension-side auth UI state immediately and notify background; open web app to complete Clerk sign-out.
    await this.setAuthState({ status: 'unauthenticated', onboardingComplete: false, user: null });
    try { await chrome.runtime.sendMessage({ action: 'ws_extension_sign_out' }); } catch {}
    await chrome.tabs.create({ url: this.getWebUrl('/', { authAction: 'signOut' }) });
  }

  async send(action) {
    return chrome.runtime.sendMessage({ action });
  }

  async refreshStatus() {
    try {
      const response = await this.withTimeout(this.send('get_status'), 1500, 'status-timeout');
      if (response && response.state) {
        this.state = response.state;
        if (response.auth) this.mergeAuth(response.auth);
      } else if (response && response.success === false) {
        this.state.lifecycleState = 'ERROR';
        this.state.message = 'Failed to load status.';
        this.state.detail = response.error || '';
      } else if (response === null) {
        // Timeout/unavailable background — keep UI usable (unauth entry or last known state)
        if (!this.state || !this.state.lifecycleState) {
          this.state = { ...this.state, lifecycleState: 'DEGRADED', message: 'Background unavailable.', detail: 'Open popup again or reload extension.' };
        }
      }
    } catch (error) {
      this.state.lifecycleState = 'ERROR';
      this.state.message = 'Failed to communicate with background.';
      this.state.detail = error && error.message ? error.message : String(error);
    }
    this.render();
  }

  async startSession() {
    const btn = this.els.startBtn;
    if (btn) btn.disabled = true;
    try {
      const response = await this.send('start_session');
      if (response && response.state) this.state = response.state;
      if (!response || response.success === false) {
        this.showTransientError(response && response.error ? response.error : 'Failed to start session');
      }
    } catch (error) {
      this.showTransientError(error && error.message ? error.message : String(error));
    } finally {
      if (btn) btn.disabled = false;
      this.render();
    }
  }

  async stopSession() {
    const btn = this.els.stopBtn;
    if (btn) btn.disabled = true;
    try {
      const response = await this.send('stop_session');
      if (response && response.state) this.state = response.state;
      if (!response || response.success === false) {
        this.showTransientError(response && response.error ? response.error : 'Failed to stop session');
      }
    } catch (error) {
      this.showTransientError(error && error.message ? error.message : String(error));
    } finally {
      if (btn) btn.disabled = false;
      this.render();
    }
  }

  showTransientError(message) {
    const detailEl = this.els.detail || this.els.globalError;
    if (!detailEl) return;
    const isGlobal = detailEl === this.els.globalError;
    detailEl.textContent = message || 'An error occurred.';
    detailEl.classList.remove('hidden');
    if (!isGlobal) detailEl.style.color = '#fca5a5';
    setTimeout(() => {
      if (!isGlobal) detailEl.style.color = '';
      if (isGlobal) detailEl.classList.add('hidden');
      this.render();
    }, 3000);
  }

  formatTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  getStatusLabel() {
    switch (this.state.lifecycleState) {
      case 'PREPARING': return '⏳ PREPARING';
      case 'READY': return '✅ READY TO START';
      case 'STARTING': return '⏳ STARTING SESSION';
      case 'ACTIVE': return '✅ SESSION ACTIVE';
      case 'DEGRADED': return '⚠️ SYSTEM NOT READY';
      case 'ERROR': return '⚠️ ERROR';
      default: return this.state.lifecycleState || 'UNKNOWN';
    }
  }

  getStatusClass() {
    switch (this.state.lifecycleState) {
      case 'ACTIVE': return 'status active';
      case 'READY':
      case 'INACTIVE': return 'status ready';
      case 'PREPARING':
      case 'STARTING': return 'status preparing';
      case 'DEGRADED':
      case 'ERROR':
      default: return 'status degraded';
    }
  }

  getViewName() {
    const a = this.auth || { status: 'loading' };
    if (a.status === 'loading') return 'loading';
    if (a.status !== 'authenticated') return 'unauth';
    if (!a.onboardingComplete) return 'onboarding';
    return 'complete';
  }

  render() {
    const view = this.getViewName();
    const { views } = this.els;
    if (views.loading) views.loading.classList.toggle('hidden', view !== 'loading');
    if (views.unauth) views.unauth.classList.toggle('hidden', view !== 'unauth');
    if (views.onboarding) views.onboarding.classList.toggle('hidden', view !== 'onboarding');
    if (views.complete) views.complete.classList.toggle('hidden', view !== 'complete');

    if (this.els.appPill) {
      this.els.appPill.textContent = view === 'complete' ? 'Ready' : (view === 'onboarding' ? 'Setup' : 'Command Center');
    }

    if (view === 'onboarding' && this.els.onboardingUser) {
      const name = this.auth.user && (this.auth.user.name || this.auth.user.email);
      this.els.onboardingUser.textContent = name
        ? `${name}, finish onboarding so WorkSpace can personalize your timetable and sessions.`
        : 'Finish onboarding so WorkSpace can personalize your timetable and sessions.';
    }
    if (view === 'complete' && this.els.completeUser) {
      const name = this.auth.user && (this.auth.user.name || this.auth.user.email);
      this.els.completeUser.textContent = name ? `Signed in as ${name}` : '';
    }

    if (view !== 'complete') return; // session controls rendered only in complete command-center view

    const state = this.state || {};
    const session = state.session || {};
    const isActive = !!session.active && state.lifecycleState === 'ACTIVE';
    const isReady = state.lifecycleState === 'READY';
    const isStarting = state.lifecycleState === 'STARTING';

    if (this.els.status) {
      this.els.status.className = this.getStatusClass();
      this.els.status.textContent = this.getStatusLabel();
    }
    if (this.els.substatus) this.els.substatus.textContent = state.message || '';
    if (this.els.detail && this.els.detail.style.color !== 'rgb(252, 165, 165)') this.els.detail.textContent = state.detail || '';
    if (this.els.extensionStatus) this.els.extensionStatus.textContent = state.lifecycleState || 'UNKNOWN';

    if (this.els.sessionInfo) this.els.sessionInfo.style.display = isActive ? 'block' : 'none';
    if (this.els.startBtn) {
      this.els.startBtn.classList.toggle('hidden', isActive);
      this.els.startBtn.disabled = !(isReady || isStarting === false) || isStarting || state.lifecycleState === 'PREPARING';
      if (state.lifecycleState === 'PREPARING') this.els.startBtn.textContent = 'Preparing...';
      else if (state.lifecycleState === 'STARTING') this.els.startBtn.textContent = 'Starting...';
      else this.els.startBtn.textContent = 'Start Session';
    }
    if (this.els.stopBtn) {
      this.els.stopBtn.classList.toggle('hidden', !isActive);
      this.els.stopBtn.disabled = false;
    }

    if (this.els.timer) {
      this.els.timer.textContent = (isActive && session.startTime) ? this.formatTime(Date.now() - session.startTime) : '00:00';
    }

    if (this.els.blockedList) {
      const count = session.blockedCount || 0;
      this.els.blockedList.textContent = count > 0 ? `${count} distracting site${count === 1 ? '' : 's'} blocked this session` : 'No sites blocked yet';
    }

    if (this.els.lastBlocked) {
      if (this.lastBlocked && Date.now() - this.lastBlocked.timestamp < 60_000) {
        this.els.lastBlocked.textContent = `Last blocked: ${this.lastBlocked.hostname}`;
      } else {
        this.els.lastBlocked.textContent = '';
      }
    }
  }
}

document.addEventListener('DOMContentLoaded', () => {
  new PopupController();
});
