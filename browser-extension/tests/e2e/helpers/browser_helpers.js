const os = require('os');
const path = require('path');
const fs = require('fs/promises');

async function makeTempUserDataDir(prefix = 'ws-e2e-') {
  const base = process.env.TEMP || process.env.TMP || os.tmpdir();
  const dir = path.join(base, `${prefix}${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function waitForServiceWorker(context, timeoutMs = 30000) {
  const start = Date.now();
  let worker = context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://') && w.url().includes('background_simple'));
  while (!worker) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for extension service worker. Current workers: ${context.serviceWorkers().map(w => w.url()).join(', ')}`);
    }
    try {
      worker = await context.waitForEvent('serviceworker', { timeout: 1000 });
    } catch {}
    worker = worker && worker.url().includes('background_simple') ? worker : context.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://') && w.url().includes('background_simple'));
  }
  return worker;
}

function extensionIdFromWorker(worker) {
  const m = worker.url().match(/^chrome-extension:\/\/([a-p]{32})\//);
  if (!m) throw new Error(`Could not extract extension ID from worker URL: ${worker.url()}`);
  return m[1];
}

async function getExtensionPage(context, extensionId) {
  const urlPrefix = `chrome-extension://${extensionId}/popup_simple.html`;
  let page = context.pages().find((p) => p.url().startsWith(urlPrefix));
  if (page) return page;
  page = await context.newPage();
  await page.goto(urlPrefix, { waitUntil: 'domcontentloaded' });
  return page;
}

async function sendToBackground(context, extensionId, message) {
  const page = await getExtensionPage(context, extensionId);
  return await page.evaluate((msg) => new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (resp) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ __error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp);
      });
    } catch (e) {
      resolve({ __error: String(e && e.message || e) });
    }
  }), message);
}

async function getBackgroundState(context, extensionId) {
  return await sendToBackground(context, extensionId, { action: 'get_status' });
}

async function waitForLifecycleState(context, extensionId, targetStates, timeoutMs = 45000) {
  const targets = Array.isArray(targetStates) ? targetStates : [targetStates];
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const resp = await getBackgroundState(context, extensionId);
    const state = resp && resp.state ? resp.state.lifecycleState : (resp && resp.lifecycleState) || null;
    if (targets.includes(state)) return resp;
    await new Promise((r) => setTimeout(r, 250));
  }
  const last = await getBackgroundState(context, extensionId);
  throw new Error(`Timed out waiting for lifecycle state ${targets.join('|')}. Last: ${JSON.stringify(last)}`);
}

async function waitForReadyOrActive(context, extensionId, timeoutMs = 60000) {
  return await waitForLifecycleState(context, extensionId, ['READY', 'ACTIVE', 'DEGRADED', 'ERROR', 'PREPARING', 'STARTING'], timeoutMs);
}

async function activateSessionViaBackground(context, extensionId, timeoutMs = 60000) {
  // Ensure warm readiness / READY state using production flow.
  await waitForReadyOrActive(context, extensionId, timeoutMs);
  let stateResp = await getBackgroundState(context, extensionId);
  let lifecycle = stateResp && stateResp.state ? stateResp.state.lifecycleState : null;
  if (lifecycle === 'ACTIVE') return stateResp;
  if (lifecycle !== 'READY') {
    try {
      stateResp = await waitForLifecycleState(context, extensionId, ['READY', 'ACTIVE'], timeoutMs);
      lifecycle = stateResp.state.lifecycleState;
      if (lifecycle === 'ACTIVE') return stateResp;
    } catch (e) {
      const latest = await getBackgroundState(context, extensionId);
      throw new Error(`Cannot activate session: lifecycle not READY/ACTIVE. Latest state: ${JSON.stringify(latest)}`);
    }
  }

  const startResp = await sendToBackground(context, extensionId, { action: 'start_session' });

  if (!startResp || startResp.success !== true) {
    const latest = await getBackgroundState(context, extensionId);
    throw new Error(`start_session failed: ${JSON.stringify(startResp)}; latest=${JSON.stringify(latest)}`);
  }
  await waitForLifecycleState(context, extensionId, ['ACTIVE'], 20000);
  return await getBackgroundState(context, extensionId);
}

async function openPopupPage(context, extensionId) {
  const popupUrl = `chrome-extension://${extensionId}/popup_simple.html`;
  let page = context.pages().find((p) => p.url().startsWith(popupUrl));
  if (!page) {
    page = await context.newPage();
    await page.goto(popupUrl, { waitUntil: 'domcontentloaded' });
  } else {
    await page.bringToFront();
  }
  return page;
}

async function activateSessionViaPopup(context, extensionId, timeoutMs = 60000) {
  await waitForLifecycleState(context, extensionId, ['READY', 'ACTIVE'], timeoutMs);
  let state = await getBackgroundState(context, extensionId);
  if (state && state.state && state.state.lifecycleState === 'ACTIVE') return state;
  const popup = await openPopupPage(context, extensionId);
  await popup.waitForSelector('#startBtn', { timeout: 10000 });
  await popup.waitForFunction(() => {
    const btn = document.getElementById('startBtn');
    return btn && !btn.disabled;
  }, null, { timeout: timeoutMs });
  await popup.click('#startBtn');
  await waitForLifecycleState(context, extensionId, ['ACTIVE'], 20000);
  return await getBackgroundState(context, extensionId);
}

function findPageByHostname(context, hostname) {
  return context.pages().find((p) => {
    try { return new URL(p.url()).hostname === hostname; } catch { return false; }
  });
}

function findPagesByHostnames(context, hostnames) {
  const set = new Set(Array.isArray(hostnames) ? hostnames : [hostnames]);
  return context.pages().filter((p) => {
    try { return set.has(new URL(p.url()).hostname); } catch { return false; }
  });
}

async function attachDiagnostics(context, testInfo) {
  const workers = context.serviceWorkers().map((w) => w.url());
  const pages = context.pages().map((p) => ({ url: p.url() }));
  await testInfo.attach('browser-state.json', {
    body: Buffer.from(JSON.stringify({ workers, pages }, null, 2)),
    contentType: 'application/json',
  });
}

module.exports = {
  makeTempUserDataDir,
  waitForServiceWorker,
  extensionIdFromWorker,
  getExtensionPage,
  sendToBackground,
  getBackgroundState,
  waitForLifecycleState,
  waitForReadyOrActive,
  activateSessionViaBackground,
  openPopupPage,
  activateSessionViaPopup,
  findPageByHostname,
  findPagesByHostnames,
  attachDiagnostics,
};
