import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { launchHarness } from '../scripts/browser-harness.js';
import { readGif } from './helpers/gif-reader.js';

test('real browser: find, zoom, article, unsaved changes and GIF recording', { timeout: 120000, skip: !existsSync(process.env.CHROMIUM_BINARY || '/usr/lib/chromium/chromium') }, async (t) => {
  const { call, cdp, url, runtimeDir, sessionId } = await launchHarness(t);
  const { tab_id } = await call('browser_open', { url });
  await call('browser_wait', { tab_id, text: 'Browser fixture' });
  const js = async (expression) => (await call('browser_evaluate', { tab_id, expression })).result.value;
  const find = (query) => call('browser_find', { tab_id, query });

  const trash = await find('excluir produto 123');
  assert.match(trash.split('\n')[0], /^link \[e\d+\].*hint="trash".*Produto 123/);
  await call('browser_act', { tab_id, action: 'click', uid: trash.match(/\[(e\d+)\]/)[1] });
  assert.equal(await js('location.hash'), '#d123');
  const print = await find('imprimir'); assert.match(print, /clickable.*print/);
  await call('browser_act', { tab_id, action: 'click', uid: print.match(/\[(e\d+)\]/)[1] }); assert.equal(await js('document.title'), 'printed');
  assert.match(await find('botão emitir segunda via'), /No element matches|No clear match/);
  assert.ok((await find('campo name')).length < (await call('browser_snapshot', { tab_id })).length / 3);

  const article = await call('browser_extract', { tab_id, mode: 'article' });
  assert.match(article.text, /^## Artigo de exemplo\n\nO primeiro parágrafo[\s\S]*O segundo parágrafo detalha as ideias/);
  assert.doesNotMatch(article.text, /Menu lateral|Rodapé|oculto/);
  const part = await call('browser_extract', { tab_id, mode: 'article', offset: 3, max_chars: 9 });
  assert.deepEqual([part.text, part.truncated], ['Artigo de', true]);

  // clip follows the viewport even when scrolled; zoom enlarges it.
  await js('(()=>{const d=document.createElement("div");d.id="mark";d.style.cssText="position:absolute;left:100px;top:1000px;width:40px;height:20px;background:rgb(10,200,30)";document.body.append(d);scrollTo(0,900)})()');
  const top = await js('document.querySelector("#mark").getBoundingClientRect().top');
  const zoomed = await call('browser_screenshot', { tab_id, clip: { x: 100, y: top, width: 40, height: 20 }, zoom: 3 });
  const { area } = JSON.parse(zoomed.content[0].text); assert.deepEqual([area.x, area.y, area.width, area.scale], [100, top, 40, 3]);
  const png = Buffer.from(zoomed.content[1].data, 'base64'); assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [120, 60]);
  const inside = async (data, body) => (await cdp.send('Runtime.evaluate', { expression: `(async()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(data)}),c=>c.charCodeAt(0));${body}})()`, awaitPromise: true, returnByValue: true }, sessionId)).result.value;
  assert.deepEqual(await inside(zoomed.content[1].data, 'const i=await createImageBitmap(new Blob([bytes]));const c=new OffscreenCanvas(i.width,i.height).getContext("2d");c.drawImage(i,0,0);return [[2,2],[117,57]].map(([x,y])=>[...c.getImageData(x,y,1,1).data].slice(0,3))'), [[10, 200, 30], [10, 200, 30]]);

  // With full_page the same area is given in page coordinates.
  const whole = await call('browser_screenshot', { tab_id, full_page: true, clip: { x: 100, y: 1000, width: 40, height: 20 } });
  assert.deepEqual(await inside(whole.content[1].data, 'const i=await createImageBitmap(new Blob([bytes]));const c=new OffscreenCanvas(i.width,i.height).getContext("2d");c.drawImage(i,0,0);return [...c.getImageData(20,10,1,1).data].slice(0,3)'), [10, 200, 30]);

  await js('scrollTo(0,0)');
  await call('browser_act', { tab_id, action: 'triple_click', selector: '#reading b' }); assert.match(await js('String(getSelection())'), /O segundo parágrafo detalha/);
  await call('browser_act', { tab_id, action: 'fill', selector: '#name', text: 'abcdef' });
  await call('browser_act', { tab_id, action: 'press_key', key: 'Backspace', repeat: 4 }); assert.equal(await js('document.querySelector("#name").value'), 'ab');
  assert.equal((await call('browser_act', { tab_id, action: 'click', selector: '#click', repeat: 2 }, { allowError: true })).code, 'INVALID_ARGUMENT');

  // Unsaved work survives by default.
  await js('window.onbeforeunload=(e)=>{e.preventDefault();return "x"}');
  for (const attempt of [['browser_act', { tab_id, action: 'navigate', url: `${url}/other` }], ['browser_tab', { tab_id, action: 'reload' }]]) assert.equal((await call(...attempt, { allowError: true })).code, 'UNSAVED_CHANGES');
  assert.equal(await js('document.querySelector("#name").value'), 'ab');
  await call('browser_act', { tab_id, action: 'navigate', url: `${url}/other`, discard_changes: true });
  await call('browser_wait', { tab_id, condition: 'url', text: '/other' }); await call('browser_wait', { tab_id, text: 'Browser fixture' });

  // Recording.
  const timed = async (fn) => { const at = performance.now(); await fn(); return Math.round(performance.now() - at); };
  const plain = await timed(() => call('browser_act', { tab_id, action: 'click', selector: '#click' }));
  assert.equal((await call('browser_record', { tab_id, action: 'stop' }, { allowError: true })).code, 'NOT_RECORDING');
  await call('browser_record', { tab_id, action: 'start' });
  const recorded = await timed(() => call('browser_act', { tab_id, action: 'click', selector: '#click', note: 'Conferindo o resultado' }));
  await call('browser_batch', { tab_id, steps: [{ type: 'act', action: 'fill', selector: '#name', text: 'Texto-Digitado' }, { type: 'act', action: 'fill', selector: '#password', text: 'segredo-9' }, { type: 'act', action: 'select', selector: '#select', text: 'Two' }] });
  assert.equal((await call('browser_status')).recordings.length, 1);
  const made = await call('browser_record', { tab_id, action: 'stop', name: 'Fluxo de Teste ../x' });
  assert.equal(path.dirname(made.path), path.join(runtimeDir, 'recordings')); assert.match(path.basename(made.path), /^fluxo-de-teste-x-.*\.gif$/);
  assert.equal((await fs.stat(made.path)).mode & 0o777, 0o600);
  const file = await fs.readFile(made.path);
  assert.equal(readGif(file).frames.length, made.frames); assert.ok(made.frames >= 6);
  // The browser's own decoder must agree.
  const native = await js(`(async()=>{const bytes=Uint8Array.from(atob(${JSON.stringify(file.toString('base64'))}),c=>c.charCodeAt(0));const d=new ImageDecoder({data:bytes,type:"image/gif"});await d.tracks.ready;await d.completed;const {image}=await d.decode({frameIndex:d.tracks.selectedTrack.frameCount-1});return [d.tracks.selectedTrack.frameCount,image.displayWidth,image.displayHeight]})()`);
  assert.deepEqual(native, [made.frames, made.width, made.height]);
  const box = await js('(r=>[r.x+r.width/2,r.y+r.height/2,innerWidth])(document.querySelector("#password").getBoundingClientRect())');
  const gif = readGif(file); const last = gif.frames.at(-1).pixels; const scale = gif.width / box[2];
  assert.ok(gif.colors[last[Math.round(box[1] * scale) * gif.width + Math.round(box[0] * scale)]].every((c) => Math.abs(c - 51) < 8), 'password is masked');
  console.log(`# click ${plain}ms, recorded ${recorded}ms, gif ${made.frames} frames ${made.bytes} bytes`);
  if (process.env.GLINT_SHOTS) await fs.copyFile(made.path, `${process.env.GLINT_SHOTS}/flow.gif`);
});
