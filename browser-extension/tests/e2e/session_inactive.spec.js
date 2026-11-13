const { test, expect } = require('./fixtures/extension.fixture');
const { getBackgroundState, waitForLifecycleState } = require('./helpers/browser_helpers');

test.describe('Group A - Session inactive: no enforcement', () => {
  test('no distraction enforcement occurs while session is inactive', async ({ context, extension, mockBackend }, testInfo) => {
    // 1. Launch/wait for extension background worker readiness
    const worker = extension.worker;
    expect(worker).toBeTruthy();
    expect(worker.url()).toContain('background_simple.js');

    // 2-4. Do not start session; wait for background to settle into a known lifecycle state and verify INACTIVE session
    await waitForLifecycleState(context, extension.extensionId, ['READY', 'PREPARING', 'DEGRADED', 'ERROR'], 60000);
    const initial = await getBackgroundState(context, extension.extensionId);
    await testInfo.attach('initial-background-state.json', { body: Buffer.from(JSON.stringify(initial, null, 2)), contentType: 'application/json' });
    expect(initial.success).toBeTruthy();
    expect(initial.state.session.active).toBe(false);
    expect(initial.state.lifecycleState).not.toBe('ACTIVE');

    // Clear request history so we can observe whether any classification is triggered during this scenario.
    // NOTE: Classification requests and enforcement are separate behaviors; we do not fail solely on requests.
    mockBackend.clearRequests();

    // 5. Open Instagram
    const ig = await context.newPage();
    await ig.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});

    // 6. Open YouTube
    const ytHome = await context.newPage();
    await ytHome.goto('https://www.youtube.com/', { waitUntil: 'domcontentloaded' });

    // 7. Navigate to a controlled YouTube video classified as DISTRACTION
    const distractVid = 'ccccccccccc'; // chosen for this scenario
    mockBackend.setClassification(distractVid, 'DISTRACTION');
    await ytHome.goto(`https://www.youtube.com/watch?v=${distractVid}`, { waitUntil: 'domcontentloaded' });

    // 8. Switch between Instagram and YouTube (tab activation) and allow time for any (incorrect) enforcement
    await ig.bringToFront();
    await ytHome.bringToFront();
    await ig.bringToFront();
    await ytHome.bringToFront();

    // Wait deterministically for classification request observation window if it happens, but do not require it.
    // Give extension ample time to (incorrectly) enforce if gating is broken.
    await new Promise((r) => setTimeout(r, 4000));

    // 9. Observe browser state - no enforcement while inactive
    expect(ig.isClosed(), 'Instagram tab should remain open while session inactive').toBeFalsy();
    expect(ytHome.isClosed(), 'YouTube tab should remain open while session inactive').toBeFalsy();

    await expect.poll(async () => {
      try { return new URL(ig.url()).hostname; } catch { return ''; }
    }, { timeout: 5000 }).toBe('www.instagram.com');

    await expect.poll(async () => ytHome.url(), { timeout: 5000 }).toContain(`v=${distractVid}`);

    // Session remains inactive
    const finalState = await getBackgroundState(context, extension.extensionId);
    expect(finalState.success).toBeTruthy();
    expect(finalState.state.session.active).toBe(false);
    expect(finalState.state.lifecycleState).not.toBe('ACTIVE');

    // Record classification observations for audit (not a failure criterion per instructions)
    const classifyReqs = mockBackend.getRequests({ method: 'POST', path: '/analyze/youtube' });
    await testInfo.attach('classification-requests-observed.json', {
      body: Buffer.from(JSON.stringify(classifyReqs, null, 2)),
      contentType: 'application/json',
    });

    // Critical acceptance: no Layer 1 removal, no Layer 2 redirect, tabs/URLs unchanged, switching didn't activate
    const igPages = context.pages().filter((p) => { try { return new URL(p.url()).hostname.includes('instagram.com'); } catch { return false; } });
    expect(igPages.length).toBe(1);
  });
});
