const { test: base, chromium, expect } = require('@playwright/test');
const fs = require('fs/promises');
const path = require('path');
const { MockBackend } = require('./mock_backend');
const { installMockPages } = require('./mock_pages');
const {
  makeTempUserDataDir,
  waitForServiceWorker,
  extensionIdFromWorker,
  getBackgroundState,
  waitForLifecycleState,
  activateSessionViaBackground,
  attachDiagnostics,
  sendToBackground,
} = require('../helpers/browser_helpers');

const extensionPath = path.resolve(__dirname, '..', '..', '..'); // browser-extension/

const test = base.extend({
  mockBackend: async ({}, use, testInfo) => {
    const backend = new MockBackend({
      host: '127.0.0.1',
      port: 8000,
      // Default to EDUCATION_WORK so warmup classify calls succeed and readiness can become READY.
      defaultClassification: 'EDUCATION_WORK',
    });
    try {
      await backend.start();
    } catch (err) {
      await testInfo.attach('mock-backend-start-error.txt', {
        body: Buffer.from(String(err && err.stack || err)),
        contentType: 'text/plain',
      });
      throw err;
    }
    await use(backend);
    try {
      await testInfo.attach('mock-backend-requests.json', {
        body: Buffer.from(JSON.stringify(backend.requests, null, 2)),
        contentType: 'application/json',
      });
    } catch {}
    await backend.stop();
  },

  userDataDir: async ({}, use) => {
    const dir = await makeTempUserDataDir();
    await use(dir);
    // Best-effort cleanup (Chromium may hold locks briefly on Windows)
    for (let i = 0; i < 5; i++) {
      try { await fs.rm(dir, { recursive: true, force: true }); break; } catch { await new Promise(r => setTimeout(r, 300)); }
    }
  },

  context: async ({ userDataDir, mockBackend }, use, testInfo) => {
    const workerErrors = [];
    const pageErrors = [];
    const consoleErrors = [];
    const requestFailures = [];

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless: false,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-popup-blocking',
      ],
      viewport: { width: 1280, height: 800 },
    });

    await installMockPages(context);

    context.on('page', (page) => {
      page.on('pageerror', (err) => pageErrors.push({ url: page.url(), error: String(err && err.stack || err) }));
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push({ url: page.url(), text: msg.text() });
      });
      page.on('requestfailed', (req) => requestFailures.push({ url: req.url(), failure: req.failure() && req.failure().errorText, method: req.method() }));
    });

    // Capture existing and future service worker errors
    const attachWorker = (worker) => {
      if (!worker.url().startsWith('chrome-extension://')) return;
      worker.on('console', (msg) => {
        if (msg.type() === 'error') workerErrors.push({ worker: worker.url(), text: msg.text() });
      });
      worker.on('pageerror', (err) => workerErrors.push({ worker: worker.url(), error: String(err && err.stack || err) }));
    };
    context.serviceWorkers().forEach(attachWorker);
    context.on('serviceworker', attachWorker);

    try {
      await use(context);
    } finally {
      const diag = { workerErrors, pageErrors, consoleErrors, requestFailures };
      await testInfo.attach('diagnostics.json', { body: Buffer.from(JSON.stringify(diag, null, 2)), contentType: 'application/json' });
      if (testInfo.status !== testInfo.expectedStatus) {
        await attachDiagnostics(context, testInfo).catch(() => {});
        try {
          const pages = context.pages();
          if (pages.length) {
            const shot = await pages[pages.length - 1].screenshot({ fullPage: true });
            await testInfo.attach('failure-page.png', { body: shot, contentType: 'image/png' });
          }
        } catch {}
      }
      await context.close();
    }
  },

  extension: async ({ context }, use, testInfo) => {
    const worker = await waitForServiceWorker(context, 30000);
    const extensionId = extensionIdFromWorker(worker);
    if (!worker.url().includes('background_simple.js')) {
      throw new Error(`Unexpected service worker script: ${worker.url()}`);
    }
    const initialState = await getBackgroundState(context, extensionId);
    await testInfo.attach('extension-info.json', {
      body: Buffer.from(JSON.stringify({ extensionId, workerUrl: worker.url(), initialState }, null, 2)),
      contentType: 'application/json',
    });
    await use({ worker, extensionId, extensionPath, context });
  },
});

async function ensureActiveSession(extension, mockBackend, testInfo) {
  // Wait for background warmup/readiness against the deterministic mock backend, then activate via production flow.
  try {
    await waitForLifecycleState(extension.context, extension.extensionId, ['READY', 'ACTIVE', 'DEGRADED', 'PREPARING', 'STARTING'], 60000);
    const resp = await activateSessionViaBackground(extension.context, extension.extensionId, 60000);
    if (testInfo) {
      await testInfo.attach('session-activation.json', { body: Buffer.from(JSON.stringify(resp, null, 2)), contentType: 'application/json' });
    }
    return resp;
  } catch (err) {
    let latest = null;
    try { latest = await getBackgroundState(extension.context, extension.extensionId); } catch {}
    try {
      await testInfo.attach('session-activation-failure.json', {
        body: Buffer.from(JSON.stringify({
          err: String(err && err.stack || err),
          latest,
          requests: mockBackend ? mockBackend.requests : [],
        }, null, 2)),
        contentType: 'application/json',
      });
    } catch {}
    throw err;
  }
}

async function getBgState(extension) {
  return getBackgroundState(extension.context, extension.extensionId);
}

async function sendBg(extension, message) {
  return sendToBackground(extension.context, extension.extensionId, message);
}

module.exports = { test, expect, extensionPath, ensureActiveSession, getBgState, sendBg };
