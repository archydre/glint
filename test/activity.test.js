import test from 'node:test';
import assert from 'node:assert/strict';
import { createActivity } from '../extension/activity.js';
import { showNote } from '../extension/pointer.js';

function memory() { let data = {}; return { get: async (key) => structuredClone({ [key]: data[key] }), set: async (patch) => { data = { ...data, ...structuredClone(patch) }; } }; }

test('messages reach only their agent, once, and survive a worker restart', async () => {
  const storage = memory();
  const first = createActivity({ storage });
  await first.seeAgent('a', { name: 'claude-code', group: 'G' });
  await first.send('a', { text: 'use a outra conta' });
  const restarted = createActivity({ storage }); await restarted.load();
  assert.equal(restarted.hasMessages('a'), true); assert.equal(restarted.hasMessages('b'), false);
  assert.deepEqual(await restarted.take('b'), []);
  assert.deepEqual(await restarted.take('a'), [{ text: 'use a outra conta' }]);
  assert.deepEqual(await restarted.take('a'), []);
});
test('history is bounded', async () => {
  const log = createActivity({ storage: memory() });
  for (let i = 0; i < 210; i++) await log.add({ method: 'act' });
  const { entries } = await log.view();
  assert.equal(entries.length, 200); assert.equal(entries.at(-1).id, 210);
});
test('note text is passed as data, never as markup', async () => {
  let expression;
  await showNote({ sendCommand: async (_t, _m, p) => { expression = p.expression; return { result: { value: true } }; } }, 1, '</script><b>"x"');
  assert.match(expression, /textContent = text/); assert.doesNotMatch(expression, /innerHTML/);
  assert.ok(expression.includes(JSON.stringify('</script><b>"x"')));
});
