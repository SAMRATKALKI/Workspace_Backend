const { test, expect, ensureActiveSession, getBgState } = require('./fixtures/extension.fixture');

function hostCount(context, host) {
  return context.pages().filter((p) => {
    try { return new URL(p.url()).hostname === host; } catch { return false; }
  }).length;
}

test.describe('Group F - Layer 1 domain enforcement (from actual production config)', () => {
  test('F1: configured blocked domains and subdomains are removed; allowed/unknown/internal follow policy', async ({ context, extension, mockBackend }, testInfo) => {
    await ensureActiveSession(extension, mockBackend, testInfo);

    // Instagram (blocked)
    const ig = await context.newPage();
    const igClosed = ig.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    await ig.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await igClosed;
    await expect.poll(() => hostCount(context, 'www.instagram.com'), { timeout: 15000 }).toBe(0);

    // Additional configured blocked domain: facebook.com
    const fb = await context.newPage();
    const fbClosed = fb.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    await fb.goto('https://www.facebook.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await fbClosed;
    await expect.poll(() => hostCount(context, 'www.facebook.com'), { timeout: 15000 }).toBe(0);

    // Matching blocked subdomain: m.facebook.com (hostnameMatches facebook.com)
    const mfb = await context.newPage();
    const mfbClosed = mfb.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    await mfb.goto('https://m.facebook.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await mfbClosed;
    await expect.poll(() => hostCount(context, 'm.facebook.com'), { timeout: 15000 }).toBe(0);

    // Allowed domain: github.com (ALLOWED_DOMAIN) remains
    const gh = await context.newPage();
    await gh.goto('https://github.com/', { waitUntil: 'domcontentloaded' });
    await new Promise((r) => setTimeout(r, 2000));
    expect(gh.isClosed()).toBeFalsy();
    expect(new URL(gh.url()).hostname).toBe('github.com');

    // Unknown domain: follows current production policy (UNKNOWN_DOMAIN -> allowed for now)
    const unk = await context.newPage();
    await unk.goto('https://unknown-example.test/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await new Promise((r) => setTimeout(r, 2000));
    expect(unk.isClosed()).toBeFalsy();

    // Internal Chrome URL: no inappropriate enforcement (extension cannot enforce internal pages the same way; verify not treated as blocked domain)
    // Opening chrome://version may be restricted in some contexts, but extension should skip internal URLs per classifyDomain
    const internal = await context.newPage();
    let internalNavOk = true;
    try {
      await internal.goto('chrome://version/', { waitUntil: 'domcontentloaded' });
    } catch (e) {
      internalNavOk = false;
    }
    await new Promise((r) => setTimeout(r, 1000));
    if (internalNavOk) {
      expect(internal.isClosed()).toBeFalsy();
    } else {
      // Navigation to chrome:// can be blocked by browser policy; record limitation
      await testInfo.attach('chrome-internal-navigation.json', {
        body: Buffer.from(JSON.stringify({ note: 'chrome://version navigation may be restricted in automation context; internal URL handling not fully asserted in-browser.' }, null, 2)),
        contentType: 'application/json',
      });
    }

    const state = await getBgState(extension);
    expect(state.state.lifecycleState).toBe('ACTIVE');
    expect(state.state.session.blockedCount).toBeGreaterThanOrEqual(3);
  });

  test('F2: multiple blocked tabs opened independently are each handled', async ({ context, extension, mockBackend }, testInfo) => {
    await ensureActiveSession(extension, mockBackend, testInfo);
    const p1 = await context.newPage();
    const p2 = await context.newPage();
    const c1 = p1.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    const c2 = p2.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    await Promise.all([
      p1.goto('https://www.netflix.com/', { waitUntil: 'domcontentloaded' }).catch(() => {}),
      p2.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {}),
    ]);
    await Promise.all([c1, c2]);
    await expect.poll(() => hostCount(context, 'www.netflix.com'), { timeout: 15000 }).toBe(0);
    await expect.poll(() => hostCount(context, 'www.instagram.com'), { timeout: 15000 }).toBe(0);
  });
});
