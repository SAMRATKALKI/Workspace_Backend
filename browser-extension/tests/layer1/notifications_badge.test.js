'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker } = require('./layer1_harness');

test('Layer 1 notifications, badge, and blocked-count behavior', async (t) => {
  await t.test('blocked website triggers expected notification and badge updates', async () => {
    const w = await bootLayer1Worker();
    const tab = { id: 1, url: 'https://www.instagram.com/' };
    w.tabs.set(1, tab);
    await w.monitor.handleTabChange(tab);

    assert.equal(w.calls.notifications.create.length, 1);
    const n = w.calls.notifications.create[0];
    assert.match(n.id, /^workspace-focus-/);
    assert.equal(n.options.type, 'basic');
    assert.equal(n.options.iconUrl, 'chrome-extension://test/icons/icon48.png');
    assert.equal(n.options.title, 'WorkSpace');
    assert.equal(n.options.message, 'Stay focused. You can have that after your session.');
    assert.equal(n.options.silent, false);

    // Badge updated for active session with incremented blocked count
    assert.ok(w.calls.action.setBadgeText.some(d => d && d.text === '1'));
    assert.ok(w.calls.action.setBadgeBackgroundColor.some(d => d && d.color === '#ef4444'));
    assert.equal(w.monitor.blockedCount, 1);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com']);
  });

  await t.test('allowed website does not increment count or create block notification/badge count text', async () => {
    const w = await bootLayer1Worker();
    await w.navigate(2, 'https://github.com/');
    assert.equal(w.monitor.blockedCount, 0);
    assert.equal(w.calls.notifications.create.length, 0);
    assert.equal(w.calls.tabs.remove.length, 0);
    assert.ok(!w.calls.action.setBadgeText.some(d => d && d.text === '1'));
  });

  await t.test('duplicate blocked-site hostname increments count but blockedSitesList remains unique', async () => {
    const w = await bootLayer1Worker();
    w.tabs.set(10, { id: 10, url: 'https://www.instagram.com/a' });
    w.tabs.set(11, { id: 11, url: 'https://www.instagram.com/b' });
    await w.monitor.handleTabChange(w.tabs.get(10));
    await w.monitor.handleTabChange(w.tabs.get(11));
    assert.equal(w.monitor.blockedCount, 2);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com']);
    assert.deepEqual(w.calls.tabs.remove, [10, 11]);
  });

  await t.test('independent blocked tabs update state and badge counts correctly', async () => {
    const w = await bootLayer1Worker();
    await w.navigate(20, 'https://www.instagram.com/');
    await w.navigate(21, 'https://www.tiktok.com/');
    assert.equal(w.monitor.blockedCount, 2);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com', 'www.tiktok.com']);
    const badgeTexts = w.calls.action.setBadgeText.map(d => d.text);
    assert.ok(badgeTexts.includes('1'));
    assert.ok(badgeTexts.includes('2'));
  });

  await t.test('badge API failure does not corrupt blocked count or stop removal attempt', async () => {
    const w = await bootLayer1Worker({
      behavior: {
        setBadgeText: () => { throw new Error('badge text failed'); },
        setBadgeBackgroundColor: () => { throw new Error('badge color failed'); },
      },
    });
    await w.navigate(30, 'https://www.instagram.com/');
    assert.equal(w.monitor.blockedCount, 1);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com']);
    assert.deepEqual(w.calls.tabs.remove, [30], 'tab removal should still be attempted after badge failure');
    assert.equal(w.calls.notifications.create.length, 1);
  });

  await t.test('state remains consistent when tab removal fails (count/list/guard cleanup)', async () => {
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemoveAll: async () => { throw new Error('remove failed'); },
      },
    });
    await w.navigate(31, 'https://www.instagram.com/');
    assert.equal(w.monitor.blockedCount, 1);
    assert.deepEqual(w.monitor.blockedSitesList, ['www.instagram.com']);
    assert.deepEqual(w.calls.tabs.remove, [31]);
    assert.equal(w.monitor.processingTabs.has(31), false, 'processing guard must be cleaned up after failure');
  });
});
