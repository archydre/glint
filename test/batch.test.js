import test from 'node:test';
import assert from 'node:assert/strict';
import { runBatch } from '../extension/batch.js';

test('a batch awaits each step and stops before further side effects on a failed assertion', async () => {
  const effects = [];
  const steps = [{type:'act'}, {type:'assert'}, {type:'act'}];
  const result = await runBatch(steps, async (step) => {
    await Promise.resolve(); effects.push(step.type);
    return {passed:step.type!=='assert'};
  }, async () => {});
  assert.deepEqual(effects, ['act', 'assert']);
  assert.equal(result.failed_index, 1);
  assert.equal(result.completed, 1);
  assert.equal(result.results.length, 2);
});
test('errors retain successful step results without replaying earlier actions', async () => {
  let calls = 0;
  const result = await runBatch([{type:'act'}, {type:'wait'}, {type:'act'}], async () => {
    if (++calls === 2) throw Object.assign(new Error('timeout'), {code:'TIMEOUT'});
    return {clicked:true};
  }, async () => {});
  assert.equal(calls, 2); assert.equal(result.completed, 1);
  assert.equal(result.error.code, 'TIMEOUT');
  assert.equal(result.results[0].result.clicked, true);
});
test('cancellation interrupts a batch before its next action', async () => {
  let calls = 0;
  await assert.rejects(runBatch([{type:'act'}, {type:'act'}], async () => { calls++; return {}; }, async () => {
    if (calls) throw Object.assign(new Error('stopped'), {code:'CANCELLED'});
  }), {code:'CANCELLED'});
  assert.equal(calls, 1);
});
