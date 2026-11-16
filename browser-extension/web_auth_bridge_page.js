// Page-world script: reads Clerk state from the web app and relays to isolated bridge via window.postMessage.
(function () {
  const CHANNEL = 'WS_EXT_AUTH_BRIDGE_V1';

  function safeGetClerk() {
    try { return window.Clerk || window.__WS_CLERK__ || null; } catch { return null; }
  }

  async function getSnapshot() {
    const clerk = safeGetClerk();
    if (!clerk) {
      return { available: false, authenticated: false, user: null, onboardingComplete: false, token: null };
    }
    try { if (!clerk.loaded && typeof clerk.load === 'function') await clerk.load(); } catch {}

    const user = clerk.user || null;
    const session = clerk.session || null;

    let onboardingComplete = false;
    try {
      const statusRaw = localStorage.getItem('ws_profile_status_cache');
      if (statusRaw) {
        const st = JSON.parse(statusRaw);
        if (st && (st.source === 'backend' || st.onboardingComplete !== undefined || st.profileComplete !== undefined)) {
          onboardingComplete = !!(st.onboardingComplete ?? st.profileComplete);
        }
      }
      if (!onboardingComplete) {
        const flag = localStorage.getItem('ws_profile_complete');
        if (flag === '1') onboardingComplete = true;
        else if (flag === '0') onboardingComplete = false;
        else onboardingComplete = !!localStorage.getItem('ws_profile'); // legacy fallback
      }
    } catch {
      try { onboardingComplete = !!localStorage.getItem('ws_profile'); } catch {}
    }

    if (!user || !session) {
      return { available: true, authenticated: false, user: null, onboardingComplete: false, token: null, sessionId: null };
    }

    let token = null;
    try { token = await session.getToken(); } catch { token = null; }

    const email = user.primaryEmailAddress?.emailAddress || (user.emailAddresses && user.emailAddresses[0] && user.emailAddresses[0].emailAddress) || null;
    const name = user.fullName || [user.firstName, user.lastName].filter(Boolean).join(' ') || email || null;

    return {
      available: true,
      authenticated: true,
      user: { id: user.id || null, email, name },
      onboardingComplete,
      sessionId: session.id || null,
      token: token || null,
      updatedAt: Date.now(),
    };
  }

  async function postSnapshot(reason) {
    try {
      const snapshot = await getSnapshot();
      window.postMessage({ channel: CHANNEL, type: 'SNAPSHOT', reason: reason || 'auto', snapshot }, '*');
    } catch {}
  }

  function setupClerkListener() {
    const clerk = safeGetClerk();
    if (clerk && typeof clerk.addListener === 'function') {
      try {
        clerk.addListener(() => { postSnapshot('clerk-listener'); });
      } catch {}
      postSnapshot('clerk-ready');
      return true;
    }
    return false;
  }

  window.addEventListener('message', (event) => {
    if (!event || event.source !== window || !event.data || event.data.channel !== CHANNEL) return;
    if (event.data.type === 'REQUEST_SNAPSHOT' || event.data.type === 'REQUEST_TOKEN') {
      postSnapshot(event.data.type.toLowerCase());
    }
  });

  setTimeout(() => postSnapshot('init-1'), 200);
  setTimeout(() => postSnapshot('init-2'), 800);
  setTimeout(() => postSnapshot('init-3'), 2000);
  setTimeout(() => postSnapshot('init-4'), 4000);

  let tries = 0;
  const poll = setInterval(() => {
    tries += 1;
    if (setupClerkListener() || tries > 60) clearInterval(poll);
  }, 500);

  setInterval(() => { if (!document.hidden) postSnapshot('interval'); }, 4000);
  window.addEventListener('focus', () => postSnapshot('focus'));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) postSnapshot('visible'); });
})();
