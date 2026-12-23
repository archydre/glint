import test from 'node:test';
import assert from 'node:assert/strict';
import { createPopupTracker, findSource } from '../extension/popups.js';
const wait = async () => {};

test('a popup belongs to the tab that opened it, once its address is known', async () => {
  const tracker = createPopupTracker(); tracker.opened(7, 'http://a/popup');
  const states = [{ url: '' }, { url: 'about:blank' }, { pendingUrl: 'http://a/popup' }];
  assert.equal(await findSource(tracker, { id: 9, url: '' }, async () => states.shift(), { wait }), 7);
  assert.equal(await findSource(tracker, { id: 10, url: 'http://a/popup' }, async () => null, { wait }), null, 'used once');
});
test('a tab the user opens at the same moment is never claimed', async () => {
  const tracker = createPopupTracker(); tracker.opened(7, 'http://a/popup');
  assert.equal(await findSource(tracker, { id: 9, pendingUrl: 'chrome://newtab/' }, async () => null, { wait }), null);
  assert.equal(await findSource(tracker, { id: 9, url: '' }, async () => ({ url: 'about:blank' }), { wait }), null);
  assert.equal(await findSource(tracker, { id: 9, url: '' }, async () => null, { wait }), null, 'closed tab');
});
test('blank popups are matched and announcements expire', async () => {
  let clock = 0; const tracker = createPopupTracker({ now: () => clock });
  tracker.opened(7, ''); assert.equal(await findSource(tracker, { id: 9, url: '' }, async () => ({ url: 'about:blank' }), { wait }), 7);
  tracker.opened(7, 'http://a/'); clock = 5000; assert.equal(tracker.claim('http://a/'), null);
});
