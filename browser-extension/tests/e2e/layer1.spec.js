const { test, expect, ensureActiveSession, getBgState } = require('./fixtures/extension.fixture');

const INSTAGRAM_URL = 'https://www.instagram.com/';
const ALLOWED_SAFE_URL = 'https://example.com/'; // UNKNOWN_DOMAIN in production -> not blocked by Layer 1, remains open

function countPagesForHost(context, host) {
  return context.pages().filter((p) => {
    try { return new URL(p.url()).hostname === host; } catch { return false; }
  }).length;
}

test.describe('Layer 1 browser enforcement (real extension)', () => {
  test('blocked website is actually removed in Chromium', async ({ context, extension, mockBackend }, testInfo) => {
    await ensureActiveSession(extension, mockBackend, testInfo);

    const page = await context.newPage();
    await page.goto('about:blank');

    const closePromise = page.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    await page.goto(INSTAGRAM_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});

    await closePromise;
    await expect.poll(async () => countPagesForHost(context, 'www.instagram.com'), { timeout: 15000 }).toBe(0);
    await expect.poll(async () => countPagesForHost(context, 'instagram.com'), { timeout: 2000 }).toBe(0);

    // Ensure service worker remains functional after enforcement
    const state = await getBgState(extension);
    expect(state && state.success).toBeTruthy();
    expect(state.state.lifecycleState).toBe('ACTIVE');
    expect(state.state.session.blockedCount).toBeGreaterThanOrEqual(1);
  });

  test('allowed/safe website remains open and does not trigger YouTube classification', async ({ context, extension, mockBackend }, testInfo) => {
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const page = await context.newPage();
    await page.goto(ALLOWED_SAFE_URL, { waitUntil: 'domcontentloaded' });

    await expect.poll(async () => page.url(), { timeout: 10000 }).toContain('https://example.com/');
    // Give extension time to react if it were going to (it should not remove non-blocked page)
    await page.waitForTimeout(1500);
    expect(page.isClosed()).toBeFalsy();
    await expect.poll(async () => countPagesForHost(context, 'example.com'), { timeout: 2000 }).toBe(1);

    const classifyCalls = mockBackend.getRequests({ method: 'POST', path: '/analyze/youtube' });
    expect(classifyCalls.length).toBe(0);

    const state = await getBgState(extension);
    expect(state && state.success).toBeTruthy();
    expect(state.state.lifecycleState).toBe('ACTIVE');
  });
});
