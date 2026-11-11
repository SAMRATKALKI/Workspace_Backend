// Popup controller for WorkSpace AI Tab Monitor (warm-ready lifecycle)
class PopupController {
    constructor() {
        this.state = {
            lifecycleState: 'PREPARING',
            message: 'Initializing background systems.',
            detail: '',
            readiness: null,
            session: {
                active: false,
                backendSessionId: null,
                startTime: null,
                blockedCount: 0
            }
        };
        this.lastBlocked = null;
        this.timerInterval = null;

        this.init();
    }

    init() {
        this.bindEvents();
        this.listenForUpdates();
        this.refreshStatus();
        this.timerInterval = setInterval(() => this.render(), 1000);
    }

    bindEvents() {
        document.getElementById('startBtn').addEventListener('click', () => this.startSession());
        document.getElementById('stopBtn').addEventListener('click', () => this.stopSession());
    }

    listenForUpdates() {
        chrome.runtime.onMessage.addListener((message) => {
            if (!message) return;
            if (message.type === 'tab_blocked') {
                if (typeof message.blockedCount === 'number') {
                    this.state.session.blockedCount = message.blockedCount;
                } else {
                    this.state.session.blockedCount = (this.state.session.blockedCount || 0) + 1;
                }
                this.lastBlocked = message.hostname || this.lastBlocked;
                this.render();
                this.flashStatus();
            } else if (message.type === 'lifecycle_state_changed' && message.state) {
                this.applyState(message.state);
            }
        });
    }

    async refreshStatus() {
        try {
            const response = await chrome.runtime.sendMessage({ action: 'get_status' });
            if (response && response.success && response.state) {
                this.applyState(response.state);
            } else if (response && response.state) {
                this.applyState(response.state);
            } else {
                this.applyState({
                    lifecycleState: 'ERROR',
                    message: 'Unable to read background state',
                    detail: 'Popup could not get an authoritative status from the background controller.'
                });
            }
        } catch (error) {
            this.applyState({
                lifecycleState: 'ERROR',
                message: 'Unable to read background state',
                detail: error && error.message ? error.message : String(error)
            });
        }
    }

    applyState(state) {
        // Merge authoritative state from background
        this.state = {
            ...this.state,
            ...state,
            readiness: state.readiness || this.state.readiness || null,
            session: {
                ...this.state.session,
                ...(state.session || {})
            }
        };
        this.render();
    }

    async startSession() {
        const btn = document.getElementById('startBtn');
        btn.disabled = true;
        try {
            const response = await chrome.runtime.sendMessage({ action: 'start_session' });
            if (response && response.state) {
                this.applyState(response.state);
            } else if (response && !response.success) {
                await this.refreshStatus();
            } else {
                await this.refreshStatus();
            }
        } catch (error) {
            await this.refreshStatus();
        }
    }

    async stopSession() {
        const btn = document.getElementById('stopBtn');
        btn.disabled = true;
        try {
            const response = await chrome.runtime.sendMessage({ action: 'stop_session' });
            if (response && response.state) {
                this.applyState(response.state);
            } else {
                await this.refreshStatus();
            }
        } catch (error) {
            await this.refreshStatus();
        }
    }

    flashStatus() {
        const statusEl = document.getElementById('sessionStatus');
        if (!statusEl) return;
        const original = statusEl.className;
        statusEl.className = 'status active flash';
        setTimeout(() => {
            statusEl.className = original;
        }, 1200);
    }

    formatDuration(startTime) {
        if (!startTime) return '0:00';
        const duration = Math.max(0, Date.now() - startTime);
        const minutes = Math.floor(duration / 60000);
        const seconds = Math.floor((duration % 60000) / 1000);
        return `${minutes}:${seconds.toString().padStart(2, '0')}`;
    }

    render() {
        const { lifecycleState, message, detail, session } = this.state;
        const statusEl = document.getElementById('sessionStatus');
        const detailEl = document.getElementById('statusDetail');
        const startBtn = document.getElementById('startBtn');
        const stopBtn = document.getElementById('stopBtn');
        const blockedCountEl = document.getElementById('blockedCount');
        const sessionTimeEl = document.getElementById('sessionTime');
        const currentSiteEl = document.getElementById('currentSite');
        const sessionIdEl = document.getElementById('sessionId');

        const labels = {
            PREPARING: 'Preparing...',
            READY: 'Ready to Start',
            STARTING: 'Starting...',
            ACTIVE: 'Session Active',
            ERROR: 'Error',
            DEGRADED: 'Degraded'
        };
        const classes = {
            PREPARING: 'status preparing',
            READY: 'status ready',
            STARTING: 'status starting',
            ACTIVE: 'status active',
            ERROR: 'status error',
            DEGRADED: 'status degraded'
        };

        statusEl.textContent = labels[lifecycleState] || lifecycleState || 'Unknown';
        statusEl.className = classes[lifecycleState] || 'status inactive';
        detailEl.textContent = detail || message || '';

        const canStart = lifecycleState === 'READY';
        const canStop = lifecycleState === 'ACTIVE';
        startBtn.disabled = !canStart;
        stopBtn.disabled = !canStop;

        blockedCountEl.textContent = session && typeof session.blockedCount === 'number' ? session.blockedCount : 0;
        sessionTimeEl.textContent = this.formatDuration(session && session.startTime ? session.startTime : null);
        sessionIdEl.textContent = session && session.backendSessionId ? session.backendSessionId : '-';

        if (this.lastBlocked) {
            currentSiteEl.textContent = 'Blocked: ' + this.lastBlocked;
        } else if (session && session.active) {
            currentSiteEl.textContent = 'Monitoring active';
        } else {
            currentSiteEl.textContent = '-';
        }
    }
}

// Initialize popup when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    new PopupController();
});
