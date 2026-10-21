// Simple popup for WorkSpace AI Tab Monitor
class PopupController {
    constructor() {
        this.sessionActive = false;
        this.startTime = null;
        this.blockedCount = 0;
        this.lastBlocked = null;

        this.init();
    }

    init() {
        this.bindEvents();
        this.updateUI();
        this.checkSessionStatus();
        this.listenForBlocks();
    }

    bindEvents() {
        document.getElementById('startBtn').addEventListener('click', () => this.startSession());
        document.getElementById('stopBtn').addEventListener('click', () => this.stopSession());
    }

    /**
     * Listen for real-time "tab blocked" messages from the background script
     * so the popup UI updates immediately when a distraction is removed.
     */
    listenForBlocks() {
        chrome.runtime.onMessage.addListener((message) => {
            if (message && message.type === 'tab_blocked') {
                this.blockedCount = message.blockedCount || this.blockedCount + 1;
                this.lastBlocked = message.hostname;
                this.updateUI();
                this.flashStatus();
            }
        });
    }

    /**
     * Brief visual flash on the status pill to make the block obvious.
     */
    flashStatus() {
        const statusEl = document.getElementById('sessionStatus');
        if (!statusEl) return;
        const original = statusEl.className;
        statusEl.className = 'status active flash';
        setTimeout(() => {
            statusEl.className = original;
        }, 1200);
    }

    async checkSessionStatus() {
        try {
            const response = await chrome.runtime.sendMessage({
                action: 'get_status'
            });
            
            if (response && response.active) {
                this.sessionActive = true;
                this.startTime = response.startTime;
                this.blockedCount = response.blockedCount || 0;
                this.updateUI();
            }
        } catch (error) {
            console.log('Failed to get session status:', error);
        }
    }

    async startSession() {
        try {
            const response = await chrome.runtime.sendMessage({
                action: 'start_session'  // Start session without camera
            });
            
            if (response && response.success) {
                this.sessionActive = true;
                this.startTime = Date.now();
                this.blockedCount = 0;
                this.updateUI();
                
                console.log('✅ Session started');
            } else {
                console.log('❌ Failed to start session:', response);
            }
            
        } catch (error) {
            console.log('❌ Error starting session:', error);
        }
    }

    async stopSession() {
        try {
            const response = await chrome.runtime.sendMessage({
                action: 'stop_session'
            });
            
            if (response.success) {
                this.sessionActive = false;
                this.startTime = null;
                if (this.updateInterval) {
                    clearInterval(this.updateInterval);
                }
                this.updateUI();
            }
        } catch (error) {
            console.log('Failed to stop session:', error);
        }
    }

    updateUI() {
        const startBtn = document.getElementById('startBtn');
        const stopBtn = document.getElementById('stopBtn');
        const statusEl = document.getElementById('sessionStatus');
        const blockedCountEl = document.getElementById('blockedCount');
        const sessionTimeEl = document.getElementById('sessionTime');
        const currentSiteEl = document.getElementById('currentSite');

        if (this.sessionActive) {
            startBtn.disabled = true;
            stopBtn.disabled = false;
            statusEl.textContent = 'Session Active';
            statusEl.className = 'status active';
        } else {
            startBtn.disabled = false;
            stopBtn.disabled = true;
            statusEl.textContent = 'Session Inactive';
            statusEl.className = 'status inactive';
        }

        blockedCountEl.textContent = this.blockedCount;

        if (this.lastBlocked) {
            currentSiteEl.textContent = 'Blocked: ' + this.lastBlocked;
        }

        if (this.startTime) {
            const duration = Date.now() - this.startTime;
            const minutes = Math.floor(duration / 60000);
            const seconds = Math.floor((duration % 60000) / 1000);
            sessionTimeEl.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
        } else {
            sessionTimeEl.textContent = '0:00';
        }
    }

    updateTimer() {
        if (this.sessionActive && this.startTime) {
            const duration = Date.now() - this.startTime;
            const minutes = Math.floor(duration / 60000);
            const seconds = Math.floor((duration % 60000) / 1000);
            document.getElementById('sessionTime').textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
        }
    }

    async getCurrentTab() {
        try {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            if (tabs && tabs.length > 0) {
                const tab = tabs[0];
                const url = new URL(tab.url);
                document.getElementById('currentSite').textContent = url.hostname;
            }
        } catch (error) {
            document.getElementById('currentSite').textContent = 'Unknown';
        }
    }
}

// Initialize popup when DOM is loaded
document.addEventListener('DOMContentLoaded', () => {
    new PopupController();
});
