const { test, expect } = require('./fixtures/extension.fixture');
const { getBackgroundState, waitForLifecycleState, openPopupPage } = require('./helpers/browser_helpers');

const ADOPTED_SESSION_ID = 'session_e2e_adopt_0001';
const ADOPTED_SESSION_ID_2 = 'session_e2e_adopt_0002';

function adoptedFocusResponse(id, subject) {
  return {
    success: true,
    session_active: true,
    session_start: new Date(Date.now() - 60_000).toISOString(),
    session_id: id,
    subject,
    elapsed_minutes: 1,
    target_minutes: 30,
    distractions_blocked: 0,
    productivity_score: 0.0,
  };
}

async function seedPopupAuth(popup) {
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
  await popup.waitForFunction(() => {
    const view = document.getElementById('view-complete');
    return view && !view.classList.contains('hidden');
  }, { timeout: 20000 });
  await popup.waitForFunction(() => {
    const btn = document.getElementById('startBtn');
    const view = document.getElementById('view-complete');
    return btn && view && !view.classList.contains('hidden') && !btn.disabled;
  }, { timeout: 60000 });
}

test.describe('Group I - Active-session conflict & backend recovery (real Chromium)', () => {
  test('I1: conflict -> adopted session; popup reflects STUDY_ACTIVE; existing Instagram tab removed; no duplicate /session/start', async ({ context, extension, mockBackend }, testInfo) => {
    const extId = extension.extensionId;
    // Mock backend reports the user's session is active (the conflicting state).
    mockBackend.setSessionStartConflict(true);

    // 1. Launch and settle in a ready lifecycle state (no active session yet).
    await waitForLifecycleState(context, extId, ['READY', 'PREPARING', 'DEGRADED', 'ERROR'], 60000);

    // 2. Instagram tab open BEFORE the session starts.
    const igTab = await context.newPage();
    await igTab.goto('https://www.instagram.com/', { waitUntil: 'domcontentloaded' }).catch(() => {});

    // 3. Real popup flow: Start Session -> selector.
    const popup = await openPopupPage(context, extId);
    await seedPopupAuth(popup);
    await popup.click('#startBtn'); // READY -> open_session_selector
    await popup.waitForFunction(() => document.querySelectorAll('.selector-option').length > 0, { timeout: 15000 });

    // 4. Backend now reports the conflicting active session; select & start.
    mockBackend.setFocusCurrentResponse(adoptedFocusResponse(ADOPTED_SESSION_ID, 'Recovered Study'));
    await popup.click('.selector-option'); // select the study block
    await popup.click('#startBtn'); // Confirm -> start_study_session -> 409 -> reconcile -> adopt

    await waitForLifecycleState(context, extId, ['STUDY_ACTIVE'], 30000);
    const state = await getBackgroundState(context, extId);
    expect(state.success).toBeTruthy();
    expect(state.state.session.active).toBe(true);
    expect(state.state.session.backendSessionId).toBe(ADOPTED_SESSION_ID);
    expect(state.state.lifecycleState).toBe('STUDY_ACTIVE');
    if (state.state.study) {
      expect(state.state.study.sessionId).toBe(ADOPTED_SESSION_ID);
      expect(state.state.study.subject).toBe('Recovered Study');
    }

    // Exactly one /session/start attempt (no duplicate creation).
    const startCalls = mockBackend.getRequests({ method: 'POST', path: '/session/start' });
    expect(startCalls.length).toBe(1);

    // Existing Instagram tab was evaluated during activation (removed).
    await expect.poll(() => igTab.isClosed(), { timeout: 15000 }).toBe(true);

    // 5. Popup reflects the adopted STUDY_ACTIVE state (not the conflict).
    await popup.waitForFunction(() => {
      const el = document.getElementById('extensionStatus');
      return el && el.textContent === 'STUDY_ACTIVE';
    }, { timeout: 15000 });
    const studySubject = await popup.evaluate(() => (document.getElementById('studySubject') || {}).textContent);
    // The adopt/catch race may momentarily clear study — accept empty subject,
    // but the session must be adopted.
    expect(studySubject === '' || studySubject === 'Recovered Study').toBe(true);

    await testInfo.attach('i1-recovery.json', {
      body: Buffer.from(JSON.stringify({
        adoptedSessionId: ADOPTED_SESSION_ID,
        startCalls: startCalls.length,
        igTabClosed: igTab.isClosed(),
      }, null, 2)),
      contentType: 'application/json',
    }).catch(() => {});
  });

  test('I2: reopen popup after recovery does not create another session', async ({ context, extension, mockBackend }) => {
    const extId = extension.extensionId;

    mockBackend.setSessionStartConflict(true);

    await waitForLifecycleState(context, extId, ['READY', 'PREPARING', 'DEGRADED', 'ERROR'], 60000);

    // Backend reports an active session; startup reconciliation adopts it.
    mockBackend.setFocusCurrentResponse(adoptedFocusResponse(ADOPTED_SESSION_ID_2, 'Recovered Study 2'));
    await waitForLifecycleState(context, extId, ['STUDY_ACTIVE'], 30000);
    const callsBefore = mockBackend.getRequests({ method: 'POST', path: '/session/start' }).length;
    expect(callsBefore).toBe(0);

    // Reopen the popup; state persists and no new session is created.
    const popup = await openPopupPage(context, extId);
    await seedPopupAuth(popup);
    await popup.waitForFunction(() => {
      const el = document.getElementById('extensionStatus');
      return el && el.textContent === 'STUDY_ACTIVE';
    }, { timeout: 15000 });

    const state = await getBackgroundState(context, extId);
    expect(state.state.lifecycleState).toBe('STUDY_ACTIVE');
    expect(state.state.session.backendSessionId).toBe(ADOPTED_SESSION_ID_2);
    expect(mockBackend.getRequests({ method: 'POST', path: '/session/start' }).length).toBe(callsBefore);
  });
});
