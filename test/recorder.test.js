import test from 'node:test';
import assert from 'node:assert/strict';
import { createGif, createPalette } from '../extension/gif.js';
import { createRecorder, delays, thin } from '../extension/recorder.js';
import { describeAction } from '../extension/labels.js';
import { readGif } from './helpers/gif-reader.js';

test('GIF frames decode to exactly the encoded pixels, for many sizes', () => {
  let seed = 7; const random = (n) => { seed = Math.imul(seed, 1103515245) + 12345 >>> 0; return (seed >>> 16) % n; };
  for (const [w, h, range] of [[1, 1, 2], [3, 2, 4], [17, 15, 255], [16, 16, 255], [90, 70, 255], [120, 100, 3]]) for (let round = 0; round < 6; round++) {
    const gif = createGif(w + round, h, Array.from({ length: 255 }, (_, i) => [i, 255 - i, i]));
    const first = Uint8Array.from({ length: (w + round) * h }, () => random(range)); const second = first.slice();
    for (let i = 0; i < 3; i++) second[random(second.length)] = random(range);
    gif.add(first, 1000); gif.add(second, 700); gif.add(second, 500);
    const read = readGif(gif.finish());
    assert.deepEqual(read.frames.map((f) => f.delay), [1000, 700, 500]);
    assert.deepEqual(read.frames[0].pixels, first); assert.deepEqual(read.frames[1].pixels, second); assert.deepEqual(read.frames[2].pixels, second);
    assert.deepEqual(read.frames[2].area, [0, 0, 1, 1]);
  }
});
test('palette keeps small distinct colors', () => {
  const rgba = new Uint8ClampedArray(4 * 40000).fill(255); rgba.set([200, 20, 30, 255], 400);
  const palette = createPalette(); palette.feed(rgba); const { colors, index } = palette.build();
  const out = index(rgba); assert.deepEqual(colors[out[100]], [200, 20, 30]); assert.deepEqual(colors[out[0]], [255, 255, 255]);
});
test('recordings drop repeated frames, stay bounded and belong to one agent', async () => {
  let clock = 0; let rendered;
  const recorder = createRecorder({ now: () => clock, limit: 5, render: async (frames, width) => { rendered = frames; return { bytes: new Uint8Array(10), width }; } });
  recorder.start(1, 'a');
  assert.throws(() => recorder.start(1, 'b'), { code: 'RECORDING_ACTIVE' }); assert.throws(() => recorder.start(2, 'a'), { code: 'RECORDING_ACTIVE' });
  assert.equal(recorder.add(1, 'x', 'Início'), true); assert.equal(recorder.add(1, 'x', null), false); assert.equal(recorder.add(1, 'x', 'Início'), false);
  for (let i = 0; i < 10; i++) { clock += 1000; recorder.add(1, `f${i}`, 'c'); }
  const result = await recorder.stop(1);
  assert.equal(result.frames, 5); assert.equal(result.thinned, true);
  assert.equal(rendered[0].data, 'x'); assert.equal(rendered.at(-1).data, 'f9');
  await assert.rejects(recorder.stop(1), { code: 'NOT_RECORDING' });
  recorder.start(3, 'a'); recorder.forgetClient('a'); assert.deepEqual(recorder.list(), []);
});
test('oversized recordings are reduced and frame times stay readable', async () => {
  const widths = [];
  const recorder = createRecorder({ render: async (_f, width) => { widths.push(width); return { bytes: { length: width > 500 ? 16e6 : 1000 } }; } });
  recorder.start(1, 'a', { maxWidth: 800 }); recorder.add(1, 'x', '');
  assert.equal((await recorder.stop(1)).reduced, true); assert.deepEqual(widths, [800, 560, 392]);
  assert.deepEqual(delays([{ at: 0, before: true }, { at: 100 }, { at: 60000 }]), [700, 2000, 2500]);
  assert.equal(thin([{ at: 0 }, { at: 1 }, { at: 2 }, { at: 900 }], 3).length, 3);
});
test('captions name the target, not the typed text', () => {
  assert.equal(describeAction({ method: 'act', action: 'click', target: 'Salvar' }), 'Clicou em “Salvar”');
  assert.equal(describeAction({ method: 'act', action: 'fill', target: 'Nome' }), 'Preencheu “Nome”');
});
