import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, tick } from './helpers/fake-api.js';

const endless = (check) => (async () => { for (;;) { await tick(); await check(); } })();

test('cancelling one call leaves other clients running and does not latch a stop', async () => {
  const { controller } = setup();
  const a = controller.queue('evaluate', { tab_id: 1 }, endless, { client_id: 'a', call_id: 'x' });
  let done = false;
  const b = controller.queue('evaluate', { tab_id: 2 }, async (check) => { await tick(40); await check(); done = true; return 'b'; }, { client_id: 'b', call_id: 'x' });
  await tick();
  assert.deepEqual(await Promise.all([controller.cancelCall('a', 'x'), assert.rejects(a, { code: 'CANCELLED' })]).then(([r]) => r), { cancelled: 1 });
  assert.equal(await b, 'b'); assert.equal(done, true);
  assert.equal(await controller.queue('evaluate', { tab_id: 1 }, async () => 'again', { client_id: 'a' }), 'again');
});
test('stop and cleanup only touch the calling client', async () => {
  const { controller, sent } = setup();
  for (const [tab_id, client_id] of [[1, 'a'], [2, 'b']]) await controller.queue('emulate', { tab_id, touch: true }, (check) => controller.dispatch('emulate', { tab_id, touch: true }, check, { client_id }), { client_id });
  sent.length = 0;
  await controller.control('stop', { clientId: 'a' });
  assert.ok(sent.some((c) => c.target.tabId === 1)); assert.ok(!sent.some((c) => c.target.tabId === 2));
  assert.equal(controller.status('a').stopped, true); assert.equal(controller.status('b').stopped, false);
  await assert.rejects(controller.queue('evaluate', { tab_id: 1 }, async () => 1, { client_id: 'a' }), { code: 'CANCELLED' });
  assert.equal(await controller.queue('evaluate', { tab_id: 2 }, async () => 1, { client_id: 'b' }), 1);
});
test('an agent cannot undo a pause or stop made by the user', async () => {
  const { controller } = setup();
  await controller.control('pause', { byUser: true });
  await assert.rejects(controller.control('resume', { clientId: 'a' }), { code: 'USER_PAUSED' });
  const waiting = controller.queue('evaluate', { tab_id: 1 }, async () => 'ran', { client_id: 'a' });
  await controller.control('resume', { byUser: true });
  assert.equal(await waiting, 'ran');
  await controller.control('stop', { byUser: true });
  await assert.rejects(controller.queue('evaluate', { tab_id: 1 }, async () => 1, { client_id: 'a' }), { code: 'USER_STOPPED' });
  await controller.control('resume', { byUser: true });
});
test('losing the connection cancels work without leaving execution stopped', async () => {
  const { controller } = setup();
  const call = controller.queue('evaluate', { tab_id: 1 }, endless, { client_id: 'a' });
  const rejected = assert.rejects(call, { code: 'CANCELLED' });
  await tick(); await controller.cancelAll(); await rejected;
  assert.equal(controller.status('a').stopped, false);
});
test('a dialog ends the action at once, blocks new ones and abandons later batch steps', async () => {
  let blocked = true;
  const { controller, emit } = setup({ send: async (_t, method, params) => {
    if (method === 'Input.insertText') { while (blocked) await tick(); }
    if (method === 'Runtime.evaluate') return { result: { value: null } };
    return {};
  } });
  const params = { tab_id: 1, observe: 'none', steps: [{ type: 'act', action: 'type_text', text: 'x' }, { type: 'act', action: 'type_text', text: 'never' }] };
  const run = controller.queue('batch', params, (check) => controller.dispatch('batch', params, check, {}), {});
  await tick(30);
  emit(1, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Excluir?' });
  const result = await run;
  assert.deepEqual(result.dialog, { type: 'confirm', message: 'Excluir?' });
  assert.equal(result.passed, false); assert.equal(result.completed, 0);
  await assert.rejects(controller.queue('snapshot', { tab_id: 1 }, async () => 1, {}), { code: 'DIALOG_OPEN' });
  emit(1, 'Page.javascriptDialogClosed'); blocked = false; await tick(30);
  assert.equal(await controller.queue('snapshot', { tab_id: 1 }, async () => 1, {}), 1);
});
test('a dialog during a final wait does not count as a passed batch', async () => {
  const { controller, emit } = setup({ send: async (_t, method) => method === 'Runtime.evaluate' ? { result: { value: '' } } : {} });
  const params = { tab_id: 1, steps: [{ type: 'wait', text: 'never', timeout_ms: 1000 }] };
  const run = controller.queue('batch', params, (check) => controller.dispatch('batch', params, check, {}), {});
  await tick(30);
  emit(1, 'Page.javascriptDialogOpening', { type: 'alert', message: 'x' });
  assert.equal((await run).passed, false);
});
