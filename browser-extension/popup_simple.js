// WorkSpace extension popup — command center + focus session controls
// Preserves existing Layer 1/2 session/lifecycle behavior via background messages.

const DEFAULT_WEB_BASE_URL = 'http://localhost:3000/client';
const STORAGE_KEYS = {
  webBaseUrl: 'wsWebBaseUrl',
  authState: 'wsExtensionAuthState' // { status: 'unauthenticated'|'authenticated', onboardingComplete: boolean, user?: {...}, updatedAt }
};

// ---- Timetable session selector helpers (Start Session) ----
// Validate + normalize timetable entries received from the background.
// Entries without a usable timetable entry ID are dropped; duplicates are
// removed so the two-column selector never renders the same block twice.
function sanitizeTimetableBlocks(blocks) {
  const seen = new Set();
  const out = [];
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (!block || typeof block !== 'object') continue;
    const id = typeof block.id === 'string' && block.id ? block.id : null;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const scheduledStart = typeof block.scheduled_start === 'string' && block.scheduled_start ? block.scheduled_start : null;
    const scheduledEnd = typeof block.scheduled_end === 'string' && block.scheduled_end ? block.scheduled_end : null;
    out.push({
      id,
      subject: typeof block.subject === 'string' ? block.subject.trim() : '',
      scheduledStart,
      scheduledEnd,
      durationMinutes: sanitizeDurationMinutes(block.duration_minutes) || timetableMinutesBetween(scheduledStart, scheduledEnd),
      completed: block.completed === true
    });
  }
  return out;
}

function sanitizeDurationMinutes(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function timetableMinutesBetween(start, end) {
  if (!start || !end) return 0;
  const toMinutes = (t) => {
    const p = String(t).split(':');
    const hours = Number(p[0]);
    return Number.isFinite(hours) ? hours * 60 + Number(p[1] || 0) : 0;
  };
  return Math.max(0, toMinutes(end) - toMinutes(start));
}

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
    this.selectorState = 'idle';
    this.selectorBlocks = [];
    this.selectorSelected = null;      // { id, subject } — validated timetable entry
    this.selectorStarting = false;
    this.selectorErrorMessage = '';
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
      currentWork: document.getElementById('currentWork'),
      blockedList: document.getElementById('blockedList'),
      lastBlocked: document.getElementById('lastBlocked'),
      timetableSelector: {
        container: document.getElementById('timetableSelector'),
        state: document.getElementById('timetableSelectorState'),
        list: document.getElementById('timetableSelectorList'),
        error: document.getElementById('timetableSelectorError'),
        retry: document.getElementById('timetableSelectorRetry'),
        retryBtn: document.getElementById('retryTimetableBtn')
      }
    };
  }

  bindEvents() {
    const on = (el, fn) => { if (el) el.addEventListener('click', fn); };
    on(this.els.openSignInBtn, () => this.openWebAuth('signIn'));
    on(this.els.openSignUpBtn, () => this.openWebAuth('signUp'));
    on(this.els.continueOnboardingBtn, () => this.openWebPage('/', { fallback: '/' }));
    on(this.els.openDashboardBtn, () => this.openWebPage('/modules/dashboard/pages/dashboard.html'));
    on(this.els.openTimetableBtn, () => this.openWebPage('/modules/timetable/pages/timetable.html'));
    on(this.els.signOutBtnIncomplete, () => this.signOut());
    on(this.els.signOutBtnComplete, () => this.signOut());
    // Start Session: opens the timetable selector when nothing is selected,
    // and starts the study session when a valid entry is selected.
    on(this.els.startBtn, () => {
      if (this.selectorSelected) this.startStudySession();
      else this.openTimetableSelector();
    });
    on(this.els.stopBtn, () => this.stopSession());
    on(this.els.timetableSelector.retryBtn, () => this.openTimetableSelector());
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

  async send(action, payload = {}) {
    return chrome.runtime.sendMessage({ action, ...(payload || {}) });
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
    // A completed timetable selection must not start a session.
    if (this.selectorSelected && this.isBlockCompleted(this.selectorSelected.id)) return;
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

  // Open the timetable session selector: fetch the authenticated user's
  // timetable from the background and render it as a two-column selector.
  // No session is started here; entries are display-only at this stage.
  openTimetableSelector() {
    if (this.selectorStarting) return;
    if (this.selectorState === 'loading') return; // already fetching
    this.selectorSelected = null;
    this.selectorErrorMessage = '';
    this.selectorState = 'loading';
    this.selectorBlocks = [];
    this.renderTimetableSelector();
    this.send('open_session_selector')
      .then((response) => this.applyTimetableResponse(response))
      .catch((err) => this.applyTimetableResponse({
        success: false,
        error: 'network',
        message: err && err.message ? err.message : 'Network error'
      }))
      .finally(() => this.renderTimetableSelector());
  }

  // Select a study block. Completed and invalid blocks are not selectable;
  // clicking the selected block deselects it.
  onSelectEntry(block) {
    if (!block || block.completed) return;
    if (this.selectorSelected && this.selectorSelected.id === block.id) {
      this.selectorSelected = null;
    } else {
      this.selectorSelected = { id: block.id, subject: block.subject || '' };
    }
    this.renderTimetableSelector();
    this.render();
  }

  // Backend `completed` flag is authoritative; never start a completed entry.
  isBlockCompleted(id) {
    if (!id) return false;
    const block = (this.selectorBlocks || []).find(b => b && b.id === id);
    return !!(block && block.completed);
  }

  getStartDisabled() {
    if (this.selectorStarting) return true;                 // duplicate-click guard
    if (this.selectorSelected) {
      return this.isBlockCompleted(this.selectorSelected.id); // completed cannot start
    }
    if (this.selectorState === 'entries' || this.selectorState === 'loading') return true; // selector open, no selection
    const state = this.state || {};
    const isReady = state.lifecycleState === 'READY';
    const isStarting = state.lifecycleState === 'STARTING';
    return (
      !(isReady || isStarting === false) ||
      isStarting ||
      state.lifecycleState === 'PREPARING' ||
      state.lifecycleState === 'RECOVERING' // never start while reconciling
    );
  }

  async startStudySession() {
    const block = this.selectorSelected;
    if (!block || this.selectorStarting) return;
    if (this.isBlockCompleted(block.id)) return; // disable start for completed entry
    this.selectorStarting = true;
    this.selectorErrorMessage = '';
    this.renderTimetableSelector();
    try {
      const response = await this.send('start_session', {
        timetable_entry_id: block.id,
        subject: block.subject || 'WorkSpace Focus Session'
      });
      if (response && response.state) this.state = response.state;
      if (!response || response.success === false) {
        this.showTimetableSelectorError(response && response.error ? response.error : 'Failed to start session');
      } else if (response && response.alreadyActive) {
        // Reconciled/adopted an existing active session — render its ACTIVE state.
        this.render();
      }
    } catch (err) {
      this.showTimetableSelectorError(err && err.message ? err.message : String(err));
    } finally {
      this.selectorStarting = false;
      this.renderTimetableSelector();
      this.render();
    }
  }

  showTimetableSelectorError(message) {
    this.selectorErrorMessage = message || 'Failed to start session';
    this.renderTimetableSelector();
  }

  applyTimetableResponse(response) {
    if (!response || response.success !== true) {
      const error = (response && response.error) || 'network';
      this.selectorState = ['auth', 'backend', 'network', 'invalid'].includes(error)
        ? `error:${error}`
        : 'error:invalid';
      return;
    }
    this.selectorBlocks = sanitizeTimetableBlocks(response.blocks);
    if (this.selectorBlocks.length > 0) {
      this.selectorState = 'entries';
    } else if (response.hasPlan) {
      this.selectorState = 'empty';
    } else {
      this.selectorState = 'noplan';
    }
  }

  renderTimetableSelector() {
    const sel = this.els.timetableSelector;
    if (!sel) return;
    const state = this.selectorState;
    const isError = typeof state === 'string' && state.startsWith('error:');
    const errorText = {
      'error:auth': (this.auth && this.auth.status === 'authenticated')
        ? 'Authentication failed — the schedule could not be loaded. Please sign in again or try again.'
        : 'Sign in required — open Log In to view your schedule.',
      'error:backend': 'Backend unavailable — try again in a moment.',
      'error:network': 'Could not reach the WorkSpace backend.',
      'error:invalid': 'Received an unexpected response — try again.'
    }[state] || '';
    const statusText = {
      loading: 'Loading your schedule…',
      empty: 'No study blocks scheduled for today.',
      noplan: 'No timetable has been created yet.'
    }[state] || '';

    const startError = this.selectorErrorMessage || '';

    if (sel.error) {
      sel.error.classList.toggle('hidden', !isError && !startError);
      sel.error.textContent = isError ? errorText : startError;
    }
    if (sel.retry) sel.retry.classList.toggle('hidden', !isError);
    // Show the message once: the status line carries normal states, the error
    // line carries errors so the message never appears twice in the UI.
    if (sel.state) sel.state.textContent = isError ? '' : (errorText || statusText || '');
    if (sel.list) {
      if (state === 'entries') this.renderTimetableBlocks(sel.list, this.selectorBlocks);
      else sel.list.textContent = '';
    }
    // Re-render so the Start button state (selection/disabled) stays in sync.
    this.render();
  }

  renderTimetableBlocks(list, blocks) {
    list.textContent = '';
    for (const block of blocks || []) {
      const isSelected = !block.completed && !!this.selectorSelected && this.selectorSelected.id === block.id;
      const item = document.createElement('div');
      item.className = 'timetable-item' + (block.completed ? ' completed' : '') + (isSelected ? ' selected' : '');
      item.setAttribute('data-entry-id', block.id);
      item.setAttribute('aria-disabled', block.completed ? 'true' : 'false');
      if (block.completed) item.classList.add('non-clickable');
      const title = document.createElement('div');
      title.className = 'timetable-item-title';
      title.textContent = block.subject || 'Study session';
      const timeParts = [];
      if (block.scheduledStart) {
        timeParts.push(block.scheduledEnd ? `${block.scheduledStart} – ${block.scheduledEnd}` : block.scheduledStart);
      }
      if (block.durationMinutes) timeParts.push(`${block.durationMinutes} min`);
      const meta = document.createElement('div');
      meta.className = 'timetable-item-meta';
      meta.textContent = timeParts.join(' · ');
      item.appendChild(title);
      item.appendChild(meta);
      if (!block.completed) {
        item.classList.add('clickable');
        item.addEventListener('click', () => this.onSelectEntry(block));
      }
      list.appendChild(item);
    }
  }

  formatTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  formatCountdown(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  getStatusLabel() {
    switch (this.state.lifecycleState) {
      case 'PREPARING': return '⏳ PREPARING';
      case 'READY': return '✅ READY TO START';
      case 'STARTING': return '⏳ STARTING SESSION';
      case 'RECOVERING': return '⏳ RECOVERING';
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
      case 'STARTING':
      case 'RECOVERING': return 'status preparing';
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

    if (this.els.status) {
      this.els.status.className = this.getStatusClass();
      this.els.status.textContent = this.getStatusLabel();
    }
    if (this.els.substatus) this.els.substatus.textContent = state.message || '';
    if (this.els.detail && this.els.detail.style.color !== 'rgb(252, 165, 165)') this.els.detail.textContent = state.detail || '';
    if (this.els.extensionStatus) this.els.extensionStatus.textContent = state.lifecycleState || 'UNKNOWN';

    if (this.els.sessionInfo) this.els.sessionInfo.style.display = isActive ? 'block' : 'none';
    // Current work: subject of the active study session (from the backend-derived
    // timetable entry via the background study state).
    if (this.els.currentWork) {
      const study = (isActive && session.study) || null;
      this.els.currentWork.textContent = study && study.subject ? `Current Work: ${study.subject}` : '';
    }
    if (this.els.startBtn) {
      this.els.startBtn.classList.toggle('hidden', isActive);
      this.els.startBtn.disabled = this.getStartDisabled();
      if (state.lifecycleState === 'PREPARING') this.els.startBtn.textContent = 'Preparing...';
      else if (state.lifecycleState === 'STARTING') this.els.startBtn.textContent = 'Starting...';
      else this.els.startBtn.textContent = 'Start Session';
    }
    if (this.els.timetableSelector && this.els.timetableSelector.container) {
      this.els.timetableSelector.container.classList.toggle('hidden', isActive);
    }
    if (this.els.stopBtn) {
      this.els.stopBtn.classList.toggle('hidden', !isActive);
      this.els.stopBtn.disabled = false;
    }

    if (this.els.timer) {
      let timerText = '00:00';
      if (isActive && session.startTime) {
        const study = session.study || null;
        const elapsedMs = Date.now() - session.startTime;
        if (study && study.durationMinutes) {
          // Remaining time: full session duration from the actual start, decreasing each render.
          timerText = this.formatCountdown((study.durationMinutes * 60000) - elapsedMs);
        } else {
          timerText = this.formatTime(elapsedMs); // No study/duration data — elapsed fallback, no fabricated values.
        }
      }
      this.els.timer.textContent = timerText;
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
