// Isolated-world content script: relays auth snapshots/tokens between page-world bridge and extension.
// Security note: token/snapshot messages originate from the page world on localhost; only relay on matching
// channel/source and never log secrets. Background/popup treat extension runtime as trusted boundary.
(function () {
  const CHANNEL = 'WS_EXT_AUTH_BRIDGE_V1';
  let lastSnapshot = null;
  let lastSnapshotAt = 0;
  let pendingSnapshotWaiters = [];

  function toAuthState(snapshot) {
    if (!snapshot || snapshot.authenticated !== true) {
      return {
        status: 'unauthenticated',
        onboardingComplete: false,
        user: null,
        sessionId: null,
        updatedAt: Date.now(),
        source: 'web-bridge',
      };
    }
    return {
      status: 'authenticated',
      onboardingComplete: !!snapshot.onboardingComplete,
      user: snapshot.user || null,
      sessionId: snapshot.sessionId || null,
      updatedAt: Date.now(),
      source: 'web-bridge',
    };
  }

  function resolveWaiters(snapshot) {
    const waiters = pendingSnapshotWaiters;
    pendingSnapshotWaiters = [];
    waiters.forEach((w) => {
      try { clearTimeout(w.timer); } catch {}
      try { w.resolve(snapshot || lastSnapshot || null); } catch {}
    });
  }

  function pushToBackground(snapshot) {
    if (!snapshot || snapshot.available !== true) return;
    lastSnapshot = snapshot;
    lastSnapshotAt = Date.now();
    resolveWaiters(snapshot);
    try {
      chrome.runtime.sendMessage({ type: 'ws_web_auth_state', auth: toAuthState(snapshot) }).catch(() => {});
    } catch {}
  }

  function requestSnapshotFromPage() {
    try { window.postMessage({ channel: CHANNEL, type: 'REQUEST_SNAPSHOT' }, '*'); } catch {}
  }

  function waitForFreshSnapshot(timeoutMs = 1200) {
    return new Promise((resolve) => {
      requestSnapshotFromPage();
      const timer = setTimeout(() => {
        pendingSnapshotWaiters = pendingSnapshotWaiters.filter((w) => w.timer !== timer);
        resolve(lastSnapshot || null);
      }, timeoutMs);
      pendingSnapshotWaiters.push({ resolve, timer });
    });
  }

  window.addEventListener('message', (event) => {
    if (!event || event.source !== window || !event.data) return;
    if (event.data.channel !== CHANNEL) return;
    if (event.data.type === 'SNAPSHOT') {
      pushToBackground(event.data.snapshot || null);
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return false;

    if (message.type === 'ws_get_web_auth_snapshot' || message.type === 'ws_get_web_auth_token') {
      (async () => {
        const snap = await waitForFreshSnapshot(message.type === 'ws_get_web_auth_token' ? 1500 : 1200);
        if (message.type === 'ws_get_web_auth_token') {
          sendResponse({
            ok: true,
            token: snap && snap.token ? snap.token : null,
            authenticated: !!(snap && snap.authenticated),
          });
        } else {
          sendResponse({ ok: true, snapshot: snap || null });
        }
      })();
      return true;
    }
    return false;
  });

  requestSnapshotFromPage();
  setTimeout(requestSnapshotFromPage, 500);
  setTimeout(requestSnapshotFromPage, 1500);
})();
