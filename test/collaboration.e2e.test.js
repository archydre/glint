import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import { launchHarness, poll, sleep } from '../scripts/browser-harness.js';

test('real Chromium: smart actions, agent isolation, notes and user messages', { timeout: 180000, skip: !existsSync(process.env.CHROMIUM_BINARY || '/usr/lib/chromium/chromium') }, async (t) => {
  const { call, addClient, cdp, url } = await launchHarness(t);
  const { tab_id } = await call('browser_open', { url, note: 'Abrindo a tela de teste' });
  await call('browser_wait', { tab_id, text: 'Browser fixture' });
  const js = async (expression) => (await call('browser_evaluate', { tab_id, expression })).result.value;

  // Notes are visible to the user only.
  assert.equal(await poll(() => js('document.querySelector("[data-glint-notes]")?.textContent')), 'Abrindo a tela de teste');
  const text = await call('browser_snapshot', { tab_id });
  assert.doesNotMatch(text, /Abrindo a tela/); assert.match(text, /button "Click me" \[e\d+\]/);
  assert.equal((await call('browser_assert', { tab_id, text: 'Abrindo a tela' }, { allowError: true })).passed, false);
  await call('browser_act', { tab_id, action: 'hover', selector: '#click', note: '<b>um</b>' });
  await call('browser_act', { tab_id, action: 'hover', selector: '#click', note: 'dois' });
  assert.deepEqual(await js('(s=>[s.children.length,s.querySelectorAll("b").length,getComputedStyle(s).pointerEvents])(document.querySelector("[data-glint-notes]"))'), [2, 0, 'none']);

  // Role + name, auto-wait and the page summary.
  await js('setTimeout(()=>{document.querySelector("#late").hidden=false},700)');
  const saved = await call('browser_act', { tab_id, action: 'click', role: 'button', name: 'Salvar' });
  assert.deepEqual(saved.page.messages, ['Salvo com sucesso']);
  const twin = await call('browser_act', { tab_id, action: 'click', name: 'Editar' }, { allowError: true });
  assert.equal(twin.code, 'AMBIGUOUS_TARGET');
  await call('browser_act', { tab_id, action: 'click', uid: twin.message.match(/\[(e\d+)\]/)[1] });
  const covered = await call('browser_act', { tab_id, action: 'click', selector: '#covered', timeout_ms: 300 }, { allowError: true });
  assert.equal(covered.code, 'ELEMENT_OBSTRUCTED'); assert.match(covered.message, /div#cover.*Carregando/);
  assert.deepEqual((await call('browser_act', { tab_id, action: 'select', role: 'combobox', name: 'Cidade', text: 'Cidade Dois' })).selected, ['Cidade Dois']);
  assert.equal(await js('document.querySelector("#combo").textContent'), 'Cidade Dois');
  const changed = await call('browser_act', { tab_id, action: 'click', selector: '#click', observe: 'changes' });
  assert.ok(changed.page.changes.some((line) => line.startsWith('+') && line.includes('Clicked')));

  // Ordinary text is readable; password text never is.
  const filled = await call('browser_batch', { tab_id, steps: [
    { type: 'act', action: 'fill', name: 'Name', role: 'textbox', text: 'Sample Person' }, { type: 'act', action: 'fill', selector: '#password', text: 'segredo-123' }, { type: 'act', action: 'type_text', text: 'mais-segredo' }] });
  assert.equal(filled.results[0].result.value, 'Sample Person'); assert.equal(filled.results[1].result.value, undefined);
  assert.equal(await js('document.querySelector("#name").value+"|"+document.querySelector("#password").value'), 'Sample Person|[redacted][redacted]');

  // Dialogs return immediately.
  const started = Date.now();
  const notice = await call('browser_act', { tab_id, action: 'click', selector: '#notice' });
  assert.deepEqual(notice.dialog, { type: 'alert', message: 'Confira os dados' }); assert.ok(Date.now() - started < 5000);
  assert.equal((await call('browser_snapshot', { tab_id }, { allowError: true })).code, 'DIALOG_OPEN');
  await call('browser_dialog', { tab_id, accept: true });

  // Element screenshots.
  const shot = await call('browser_screenshot', { tab_id, selector: '#click', format: 'jpeg', max_width: 100 });
  assert.equal(shot.content[1].mimeType, 'image/jpeg');

  // Two agents: cancelling, stopping and finishing a test in one does not affect the other.
  const other = await addClient('second-agent', { GLINT_GROUP: 'DEMO-2' });
  const second = await other.call('browser_open', { url });
  await other.call('browser_wait', { tab_id: second.tab_id, text: 'Browser fixture' });
  const long = call('browser_wait', { tab_id, condition: 'javascript', expression: 'window.finishNow===true', timeout_ms: 8000 });
  const abort = new AbortController();
  const cancelled = other.call('browser_evaluate', { tab_id: second.tab_id, expression: 'new Promise(()=>{})' }, { signal: abort.signal }).catch(() => 'aborted');
  await sleep(200); abort.abort(); assert.equal(await cancelled, 'aborted');
  await other.call('browser_control', { action: 'stop' });
  assert.equal((await call('browser_status')).stopped, false);
  await other.call('browser_test_start', { name: 'second' }); await other.call('browser_assert', { tab_id: second.tab_id, text: 'Browser fixture' }); assert.equal((await other.call('browser_test_finish')).status, 'passed');
  const page = (await cdp.send('Target.getTargets')).targetInfos.filter((target) => target.type === 'page' && target.url.startsWith(url));
  const sessions = await Promise.all(page.map(async ({ targetId }) => (await cdp.send('Target.attachToTarget', { targetId, flatten: true })).sessionId));
  for (const session of sessions) await cdp.send('Runtime.evaluate', { expression: 'window.finishNow=true' }, session);
  assert.equal((await long).found, true);

  // The user picks an element in the panel and comments on it; only the tab's owner receives it.
  const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome-extension://moeakdbeadbeajkbhlgeaedheligngpe/sidepanel.html' });
  const { sessionId: panel } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, panel);
  const ask = async (message) => (await cdp.send('Runtime.evaluate', { expression: `chrome.runtime.sendMessage(${JSON.stringify(message)})`, awaitPromise: true, returnByValue: true }, panel)).result.value;
  await poll(async () => (await ask({ type: 'panel-state', tab_id }))?.tab?.owner);
  const owner = (await ask({ type: 'panel-state', tab_id })).tab.owner;
  await cdp.send('Target.activateTarget', { targetId: page[0].targetId });
  assert.deepEqual(await ask({ type: 'panel-pick', tab_id }), { ok: true });
  // CDP input on the page plays the role of the user's mouse.
  let mine;
  for (const session of sessions) if ((await cdp.send('Runtime.evaluate', { expression: 'document.querySelector("#combo").textContent', returnByValue: true }, session)).result.value === 'Cidade Dois') mine = session;
  const at = (await cdp.send('Runtime.evaluate', { expression: '(()=>{const e=document.querySelector("#click");e.scrollIntoView();const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()', returnByValue: true }, mine)).result.value;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at }, mine);
  for (const type of ['mousePressed', 'mouseReleased']) await cdp.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 }, mine);
  const picked = await poll(async () => (await ask({ type: 'panel-state', tab_id })).picked);
  assert.equal(picked.element, 'button "Click me"');
  const waiting = call('browser_wait', { tab_id, condition: 'user_message', timeout_ms: 10000 }, { raw: true });
  await sleep(300);
  assert.deepEqual(await ask({ type: 'panel-send', text: 'Este botão está errado', tab_id, client_id: owner }), { ok: true });
  const delivered = JSON.parse((await waiting).content.at(-1).text).user_messages;
  assert.deepEqual(delivered, [{ text: 'Este botão está errado', tab_id, uid: picked.uid, element: 'button "Click me"' }]);
  await call('browser_act', { tab_id, action: 'click', uid: delivered[0].uid });
  assert.equal((await other.call('browser_status', {}, { raw: true })).content.length, 1);
  assert.equal((await call('browser_status', {}, { raw: true })).content.length, 1);

  // A pause by the user wins over the agent.
  await ask({ type: 'bridge-control', action: 'pause' });
  assert.equal((await call('browser_control', { action: 'resume' }, { allowError: true })).code, 'USER_PAUSED');
  await ask({ type: 'bridge-control', action: 'resume' });
  const history = (await ask({ type: 'panel-state', tab_id })).entries;
  assert.ok(history.some((entry) => entry.note === 'Abrindo a tela de teste'));
  assert.ok(!/segredo|Sample Person/.test(JSON.stringify(history)));

  if (process.env.GLINT_SHOTS) {
    const capture = async (session, name) => fs.writeFile(`${process.env.GLINT_SHOTS}/${name}.png`, Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' }, session)).data, 'base64'));
    await call('browser_act', { tab_id, action: 'click', selector: '#click', note: 'Conferindo o total do carrinho' });
    await call('browser_act', { tab_id, action: 'hover', selector: '#name', note: 'Preenchendo os dados do produto' });
    await sleep(350); await capture(mine, 'notes');
    const { targetId: popupTarget } = await cdp.send('Target.createTarget', { url: 'chrome-extension://moeakdbeadbeajkbhlgeaedheligngpe/popup.html' });
    const { sessionId: popup } = await cdp.send('Target.attachToTarget', { targetId: popupTarget, flatten: true });
    const windowId = await poll(async () => (await cdp.send('Runtime.evaluate', { expression: 'chrome.windows.getCurrent().then(w=>w.id)', awaitPromise: true, returnByValue: true }, popup)).result.value);
    const opening = await cdp.send('Runtime.evaluate', { expression: `chrome.sidePanel.open({windowId:${windowId}}).then(()=>"opened",e=>e.message)`, awaitPromise: true, userGesture: true, returnByValue: true }, popup);
    assert.equal(opening.result.value, 'opened', JSON.stringify(opening));
    await cdp.send('Target.activateTarget', { targetId: page.find((_, i) => sessions[i] === mine).targetId });
    await cdp.send('Target.activateTarget', { targetId });
    for (const [name, session, width] of [['panel', panel, 360], ['popup', popup, 360]]) for (const scheme of ['light', 'dark']) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 720, deviceScaleFactor: 1, mobile: false }, session);
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] }, session);
      await sleep(1300); await capture(session, `${name}-${scheme}`);
    }
  }
});
