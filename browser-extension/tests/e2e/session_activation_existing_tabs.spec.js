const { test, expect } = require('./fixtures/extension.fixture');
const { getBackgroundState, waitForLifecycleState, openPopupPage } = require('./helpers/browser_helpers');

test.describe('Group B - Session activation with existing tabs', () => {
  test('existing tabs are evaluated immediately after successful activation (expected product behavior)', async ({ context, extension, mockBackend }, testInfo) => {
    const extId = extension.extensionId;

    // 1. Launch, worker ready (fixture already ensures worker)
    await waitForLifecycleState(context, extId, ['READY', 'PREPARING', 'DEGRADED', 'ERROR'], 60000);

    // 2. Do not start session initially; verify inactive
    const pre = await getBackgroundState(context, extId);
    expect(pre.state.session.active).toBe(false);

    // 3. Open Instagram (Tab A)
    const tabA = await context.newPage();
    await tabA.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});

    // 4. Open educational YouTube video (Tab B)
    const eduVid = 'aaaaaaaaaaa';
    mockBackend.setClassification(eduVid, 'EDUCATION_WORK');
    mockBackend.clearRequests();
    const tabB = await context.newPage();
    await tabB.goto(`https://www.youtube.com/watch?v=${eduVid}`, { waitUntil: 'domcontentloaded' });

    // 5. Open distracting YouTube video (Tab C)
    const distVid = 'ccccccccccc';
    mockBackend.setClassification(distVid, 'DISTRACTION');
    const tabC = await context.newPage();
    await tabC.goto(`https://www.youtube.com/watch?v=${distVid}`, { waitUntil: 'domcontentloaded' });

    // 6. Verify all three remain open while inactive
    await new Promise((r) => setTimeout(r, 1500));
    expect(tabA.isClosed()).toBeFalsy();
    expect(tabB.isClosed()).toBeFalsy();
    expect(tabC.isClosed()).toBeFalsy();

    // 7-9. Open popup and click actual Start Session control (real flow)
    const popup = await openPopupPage(context, extId);
    // Popup command-center/session controls are shown in authenticated+onboarding-complete view.
    // Seed extension UI auth state (storage) so the real Start Session control is reachable in E2E
    // without modifying frozen auth implementation/sync logic.
    await popup.evaluate(async () => {
      await chrome.storage.local.set({
        wsExtensionAuthState: {
          status: 'authenticated',
          onboardingComplete: true,
          user: { name: 'E2E User', email: 'e2e@example.test' },
          updatedAt: Date.now(),
        },
      });
    });
    await popup.reload({ waitUntil: 'domcontentloaded' });
    await popup.waitForSelector('#view-complete:not(.hidden) #startBtn, #startBtn', { timeout: 15000 });
    await popup.waitForFunction(() => {
      const btn = document.getElementById('startBtn');
      const view = document.getElementById('view-complete');
      return btn && view && !view.classList.contains('hidden') && !btn.disabled;
    }, { timeout: 60000 });
    await popup.click('#startBtn');

    // Wait for ACTIVE
    await waitForLifecycleState(context, extId, ['ACTIVE'], 30000);
    const activeState = await getBackgroundState(context, extId);
    expect(activeState.state.session.active).toBe(true);
    expect(activeState.state.lifecycleState).toBe('ACTIVE');

    // Give extension time to evaluate existing tabs (expected behavior per test plan)
    await new Promise((r) => setTimeout(r, 5000));

    // Expected: Instagram (Tab A) enforced/removed. Educational Tab B remains. Distracting Tab C enforced/restored.
    // NOTE: Current production implementation (background_simple.js startSession) does not query/evaluate existing tabs;
    // it only reacts to tab events. This test asserts the intended behavior and is expected to fail until production is updated.
    const igStillOpen = !tabA.isClosed();
    await testInfo.attach('group-b-outcome.json', {
      body: Buffer.from(JSON.stringify({
        tabAClosed: tabA.isClosed(),
        tabBUrl: (() => { try { return tabB.url(); } catch { return 'closed'; } })(),
        tabCUrl: (() => { try { return tabC.url(); } catch { return 'closed'; } })(),
        note: 'If tabA still open after activation, production likely missing immediate re-evaluation of existing tabs in startSession (see checkCurrentTab vs full tab scan).',
      }, null, 2)),
      contentType: 'application/json',
    });

    // Assert expected product behavior (may fail with current implementation)
    expect(tabA.isClosed(), 'Expected Instagram tab to be removed/enforced after activation (existing tab re-evaluation). Current impl may not do this.').toBeTruthy();
    // Educational tab should remain accessible (not forced to homepage by incorrect enforcement)
    expect(tabB.isClosed()).toBeFalsy();
    await expect.poll(async () => { try { return tabB.url(); } catch { return ''; } }, { timeout: 10000 }).toContain(`v=${eduVid}`);
    // Distracting tab: expect enforcement (redirect to educational target/homepage) or at minimum not left as the raw distracting video in a bad state; per plan "classified and enforced" - likely redirected to fallback/homepage since no prior allowed target in that tab context? depends; but at least it should be handled.
    // For this scenario, C started as distracting video while inactive (no classification triggered by us while inactive in terms of enforcement) then after activation extension may classify; we mainly assert Instagram enforcement and B remains. C behavior may vary; we record.
  });
});
