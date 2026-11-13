'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { bootLayer1Worker } = require('./layer1_harness');

function trackUnhandled() {
  const unhandled = [];
  const rejections = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  const onRejection = (reason) => rejections.push(reason);
  process.on('unhandledRejection', onUnhandled);
  process.on('uncaughtException', onRejection);
  return {
    stop() {
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onRejection);
    },
    get() { return { unhandled, uncaught: rejections }; },
  };
}

test('Layer 1 Chrome API failure handling', async (t) => {
  await t.test('chrome.tabs.remove rejection is handled; state cleaned up; future events work', async () => {
    const tracker = trackUnhandled();
    try {
      let fail = true;
      const w = await bootLayer1Worker({
        behavior: {
          tabsRemoveAll: async (id) => {
            if (fail) throw new Error('remove rejected');
            w.tabs.delete(id);
          },
        },
      });
      await w.navigate(1, 'https://www.instagram.com/');
      assert.equal(w.calls.tabs.remove.length, 1);
      assert.equal(w.monitor.blockedCount, 1);
      assert.equal(w.monitor.processingTabs.has(1), false);
      assert.equal(w.calls.notifications.create.length, 1);

      fail = false;
      w.tabs.set(1, { id: 1, url: 'https://www.tiktok.com/' });
      await w.monitor.handleTabChange(w.tabs.get(1));
      assert.equal(w.calls.tabs.remove.length, 2);
      assert.equal(w.monitor.blockedCount, 2);
      await Promise.resolve();
      const errors = tracker.get();
      assert.equal(errors.unhandled.length, 0, `Unhandled rejections: ${errors.unhandled.map(String).join('; ')}`);
      assert.equal(errors.uncaught.length, 0, `Uncaught exceptions: ${errors.uncaught.map(String).join('; ')}`);
    } finally {
      tracker.stop();
    }
  });

  await t.test('chrome.notifications.create callback failure / lastError handled safely', async () => {
    const tracker = trackUnhandled();
    try {
      const w = await bootLayer1Worker({
        behavior: {
          notificationsCreate: (nid, options, cb) => {
            w.chrome.runtime.lastError = { message: 'notification failed' };
            if (cb) cb(undefined);
            w.chrome.runtime.lastError = null;
          },
        },
      });
      await w.navigate(2, 'https://www.instagram.com/');
      assert.deepEqual(w.calls.tabs.remove, [2], 'tab removal must still be attempted when notification fails');
      assert.equal(w.monitor.blockedCount, 1);
      assert.equal(w.monitor.processingTabs.has(2), false);
      await Promise.resolve();
      const errors = tracker.get();
      assert.equal(errors.unhandled.length, 0);
      assert.equal(errors.uncaught.length, 0);
    } finally {
      tracker.stop();
    }
  });

  await t.test('notification API throwing exception does not prevent intended removal attempt', async () => {
    const tracker = trackUnhandled();
    try {
      const w = await bootLayer1Worker({
        behavior: {
          notificationsCreate: () => { throw new Error('notifications.create threw'); },
        },
      });
      await w.navigate(3, 'https://www.instagram.com/');
      assert.deepEqual(w.calls.tabs.remove, [3]);
      assert.equal(w.monitor.blockedCount, 1);
      assert.equal(w.monitor.processingTabs.has(3), false);
      const errors = tracker.get();
      assert.equal(errors.unhandled.length, 0);
      assert.equal(errors.uncaught.length, 0);
    } finally {
      tracker.stop();
    }
  });

  await t.test('chrome.tabs.get rejection during activation is handled without crash', async () => {
    const tracker = trackUnhandled();
    try {
      const w = await bootLayer1Worker({
        behavior: {
          tabsGetAll: async () => { throw new Error('tab missing'); },
        },
      });
      await w.listeners.onActivated[0]({ tabId: 999 });
      await Promise.resolve();
      assert.deepEqual(w.calls.tabs.remove, []);
      const errors = tracker.get();
      assert.equal(errors.unhandled.length, 0);
      assert.equal(errors.uncaught.length, 0);
    } finally {
      tracker.stop();
    }
  });

  await t.test('chrome.action.setBadgeBackgroundColor failure handled; count consistent', async () => {
    const w = await bootLayer1Worker({
      behavior: {
        setBadgeBackgroundColor: () => { throw new Error('bg color failed'); },
      },
    });
    await w.navigate(4, 'https://www.instagram.com/');
    assert.equal(w.monitor.blockedCount, 1);
    assert.deepEqual(w.calls.tabs.remove, [4]);
    assert.equal(w.monitor.processingTabs.has(4), false);
  });

  await t.test('one API failure on one tab does not stop enforcement on another tab', async () => {
    const w = await bootLayer1Worker({
      behavior: {
        tabsRemoveAll: async (id) => {
          if (id === 10) throw new Error('remove 10 failed');
          w.tabs.delete(id);
        },
      },
    });
    await w.navigate(10, 'https://www.instagram.com/');
    await w.navigate(11, 'https://www.tiktok.com/');
    assert.deepEqual(w.calls.tabs.remove, [10, 11]);
    assert.equal(w.monitor.blockedCount, 2);
    assert.equal(w.monitor.processingTabs.has(10), false);
    assert.equal(w.monitor.processingTabs.has(11), false);
  });

  await t.test('recoverable failures do not permanently block future events', async () => {
    let mode = 'fail-notify';
    const w = await bootLayer1Worker({
      behavior: {
        notificationsCreate: (nid, options, cb) => {
          w.calls.notifications.create.push({ id: nid, options });
          if (mode === 'fail-notify') throw new Error('notify boom');
          if (cb) cb(nid);
          return nid;
        },
      },
    });
    await w.navigate(20, 'https://www.instagram.com/');
    assert.deepEqual(w.calls.tabs.remove, [20]);
    mode = 'ok';
    w.tabs.set(20, { id: 20, url: 'https://www.facebook.com/' });
    await w.monitor.handleTabChange(w.tabs.get(20));
    assert.deepEqual(w.calls.tabs.remove, [20, 20]);
    assert.equal(w.monitor.blockedCount, 2);
  });
});
