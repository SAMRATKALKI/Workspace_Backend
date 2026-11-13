const { test, expect, ensureActiveSession } = require('./fixtures/extension.fixture');

const watch = (id) => `https://www.youtube.com/watch?v=${id}`;

test.describe('Group G - Cross-layer interaction', () => {
  test('G1: Layer 1 blocks Instagram while Layer 2 handles YouTube independently', async ({ context, extension, mockBackend }, testInfo) => {
    const A = 'aaaaaaaaaaa';
    const D = 'ddddddddddd';
    mockBackend.setClassification(A, 'EDUCATION_WORK');
    mockBackend.setClassification(D, 'DISTRACTION');
    await ensureActiveSession(extension, mockBackend, testInfo);
    mockBackend.clearRequests();

    const yt = await context.newPage();
    await yt.goto(watch(A), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(A, 1, 20000);
    await expect.poll(() => yt.url(), { timeout: 10000 }).toContain(`v=${A}`);

    const ig = await context.newPage();
    const igClosed = ig.waitForEvent('close', { timeout: 20000 }).catch(() => null);
    await ig.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});
    await igClosed;
    await expect.poll(() => context.pages().filter(p => { try { return new URL(p.url()).hostname.includes('instagram.com'); } catch { return false; } }).length, { timeout: 15000 }).toBe(0);

    // YouTube tab remains functional and restores correctly on distraction
    expect(yt.isClosed()).toBeFalsy();
    await yt.goto(watch(D), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(D, 1, 20000);
    await expect.poll(() => yt.url(), { timeout: 25000 }).toContain(`v=${A}`);
  });

  test('G2: simultaneous enforcement - Instagram removed and YouTube restored', async ({ context, extension, mockBackend }, testInfo) => {
    const EDU = 'bbbbbbbbbbb';
    const DIS = 'ccccccccccc';
    mockBackend.setClassification(EDU, 'EDUCATION_WORK');
    mockBackend.setClassification(DIS, 'DISTRACTION');
    await ensureActiveSession(extension, mockBackend, testInfo);

    const yt = await context.newPage();
    await yt.goto(watch(EDU), { waitUntil: 'domcontentloaded' });
    await mockBackend.waitForClassificationRequest(EDU, 1, 20000);

    const ig = await context.newPage();
    const igClosed = ig.waitForEvent('close', { timeout: 20000 }).catch(() => null);

    // Trigger approximately simultaneously
    await Promise.all([
      ig.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {}),
      yt.goto(watch(DIS), { waitUntil: 'domcontentloaded' }).catch(() => {}),
    ]);

    await igClosed;
    await expect.poll(() => yt.url(), { timeout: 25000 }).toContain(`v=${EDU}`);
    await expect.poll(() => context.pages().filter(p => { try { return new URL(p.url()).hostname.includes('instagram.com'); } catch { return false; } }).length, { timeout: 15000 }).toBe(0);
    expect(yt.isClosed()).toBeFalsy();
  });
});
