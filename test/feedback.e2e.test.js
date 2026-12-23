import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { launchHarness, poll, sleep } from '../scripts/browser-harness.js';

const PAGE = `(()=>{
document.body.innerHTML = \`
<style>#top{position:fixed;top:0;left:0;right:0;height:40px;background:rgb(200,0,0);z-index:9}#foot{position:fixed;bottom:0;left:0;right:0;height:30px;background:rgb(0,0,200)}body{margin:60px 20px 60px}label{display:block}.gap{height:1500px}</style>
<div id="top"></div><div id="foot"></div>
<label>City <input id="city" role="combobox" aria-autocomplete="list" aria-expanded="false"></label><ul id="list" role="listbox" hidden></ul>
<label>Other <input id="other"></label>
<form id="form" onsubmit="event.preventDefault();document.title='submitted'">
<label>Full name <input id="full" name="full"></label><label>Phone <input id="phone"></label><label>Birth date <input id="birth" type="date"></label>
<label>Plan <select id="plan"><option>Free</option><option>Pro</option></select></label><label>I agree <input id="agree" type="checkbox"></label>
<label>Password <input id="pass" type="password"></label><button>Send</button></form>
<div role="option" id="o1" style="display:none">Hidden option</div><div role="option" id="o2">Shown option</div>
<div id="swap"><button class="go">Go</button></div><div class="gap"></div><p id="end">end</p>\`;
window.keys=[]; other.onkeydown=(e)=>keys.push(e.key);
phone.oninput=()=>{phone.value=phone.value.replace(/\\D/g,'').replace(/^(\\d{4})(\\d)/,'$1-$2')};
const cities=['Springfield','Springdale','Shelbyville']; let timer;
city.onkeydown=()=>{clearTimeout(timer);timer=setTimeout(()=>{const q=city.value.toLowerCase();list.innerHTML='';for(const c of cities.filter(c=>q&&c.toLowerCase().startsWith(q))){const li=document.createElement('li');li.setAttribute('role','option');li.textContent=c;li.onclick=()=>{city.value=c;list.hidden=true;city.setAttribute('aria-expanded','false')};list.append(li)}list.hidden=!list.children.length},200)};
return true})()`;

test('real browser: fixes and tools requested by an agent', { timeout: 150000, skip: !existsSync(process.env.CHROMIUM_BINARY || '/usr/lib/chromium/chromium') }, async (t) => {
  const { call, cdp, url, sessionId } = await launchHarness(t);
  const { tab_id } = await call('browser_open', { url });
  await call('browser_wait', { tab_id, text: 'Browser fixture' });
  const js = async (expression) => (await call('browser_evaluate', { tab_id, expression })).result.value;
  const act = (args, options) => call('browser_act', { tab_id, ...args }, options);
  await js(PAGE);

  await t.test('text of steps that never ran is not redacted', async () => {
    const stopped = await call('browser_batch', { tab_id, steps: [
      { type: 'act', action: 'click', selector: '#missing', timeout_ms: 100 }, { type: 'act', action: 'fill', selector: '#other', text: 'PostgreSQL' }] }, { allowError: true });
    assert.equal(stopped.failed_index, 0);
    await act({ action: 'fill', selector: '#missing', text: 'Node.js', timeout_ms: 100 }, { allowError: true });
    assert.equal(await js('"PostgreSQL Node.js"'), 'PostgreSQL Node.js');
  });
  await t.test('type_text writes in its target, optionally key by key', async () => {
    await js('full.focus()');
    await act({ action: 'type_text', selector: '#other', text: 'ab' });
    assert.deepEqual(await js('[full.value,other.value]'), ['', 'ab']);
    await js('full.focus()');
    await act({ action: 'type_text', selector: '#other', text: "c.'(%ã", by_key: true });
    assert.deepEqual(await js('[other.value,keys.join("")]'), ["abc.'(%ã", "c.'(%ã"]);
    await act({ action: 'focus', selector: '#full' }); await act({ action: 'press_key', key: 'Enter' });
    assert.equal(await js('document.title'), 'submitted');
  });
  await t.test('a replaced element is found again, except by uid', async () => {
    const uid = (await call('browser_find', { tab_id, query: 'Go button' })).match(/\[(e\w+)\]/)[1];
    await js('swap.innerHTML="<button class=go>Go</button>"; 1');
    const stale = await act({ action: 'click', uid }, { allowError: true });
    assert.equal(stale.code, 'STALE_TARGET');
    assert.equal((await call('browser_wait', { tab_id, condition: 'hidden', uid, timeout_ms: 1500 })).found, true);
    await js('window.swaps=setInterval(()=>{swap.innerHTML="<button class=go onclick=\\"window.went=true\\">Go</button>"},45);setTimeout(()=>clearInterval(swaps),900);1');
    await act({ action: 'click', selector: '.go' }); assert.equal(await js('window.went'), true);
    await js('o1.style.display="none";setTimeout(()=>{o1.style.display="block"},400);1');
    await act({ action: 'click', selector: '#o1' }); await js('o1.style.display="none"');
  });
  await t.test('visible and hidden look at every match, and timeouts explain themselves', async () => {
    assert.equal((await call('browser_wait', { tab_id, condition: 'visible', selector: '[role=option]', timeout_ms: 1000 })).found, true);
    const late = await call('browser_wait', { tab_id, condition: 'hidden', selector: '[role=option]', timeout_ms: 400 }, { allowError: true });
    assert.equal(late.code, 'TIMEOUT'); assert.match(late.message, /2 elements? matched, 1 visible/);
    assert.match((await call('browser_wait', { tab_id, condition: 'value', selector: '#other', expected: 'zzz', timeout_ms: 300 }, { allowError: true })).message, /abc/);
  });
  await t.test('autocomplete types, waits, picks and confirms in one action', async () => {
    const chosen = await act({ action: 'autocomplete', name: 'City', text: 'Spring', option: 'Springdale' });
    assert.deepEqual([chosen.selected, chosen.value, chosen.list_closed], [['Springdale'], 'Springdale', true]);
    const unsure = await act({ action: 'autocomplete', name: 'City', text: 'Spring' }, { allowError: true });
    assert.equal(unsure.error.code, 'AMBIGUOUS_TARGET'); assert.deepEqual(unsure.suggestions, ['Springfield', 'Springdale']);
    const none = await act({ action: 'autocomplete', name: 'City', text: 'Spring', option: 'Nowhere', timeout_ms: 900 }, { allowError: true });
    assert.equal(none.error.code, 'ELEMENT_NOT_FOUND');
    assert.equal(await js('"Spring"'), 'Spring');
    // Many address fields show plain elements, without any role.
    await js('(()=>{const box=document.createElement("div");other.after(box);other.value="";other.oninput=()=>setTimeout(()=>{box.innerHTML=other.value?"<div class=pac><b>Oak</b> Avenue</div><div class=pac>Pine Road</div>":"";box.querySelectorAll(".pac").forEach((el)=>{el.onclick=()=>{other.value=el.textContent;box.innerHTML=""}})},150)})()');
    const plain = await act({ action: 'autocomplete', selector: '#other', text: 'Pi', option: 'Pine Road' });
    assert.deepEqual([plain.value, plain.list_closed], ['Pine Road', true]);
  });
  await t.test('a whole form is filled and read back', async () => {
    const done = await call('browser_fill_form', { tab_id, fields: { 'Full name': 'Sample Person', '#phone': '12345678', 'Birth date': '2001-02-03', Plan: 'Pro', 'I agree': true, City: 'Shelbyville', Password: 'hunter22-x' } });
    assert.equal(done.passed, true);
    assert.deepEqual(done.fields, { 'Full name': { value: 'Sample Person' }, '#phone': { value: '1234-5678', changed_by_page: true }, 'Birth date': { value: '2001-02-03' }, Plan: { value: 'Pro' }, 'I agree': { value: true }, City: { value: 'Shelbyville' }, Password: { filled: true, sensitive: true } });
    assert.equal(await js('pass.value.length+pass.value'), '10[redacted]');
    const partial = await call('browser_fill_form', { tab_id, timeout_ms: 300, fields: { Missing: 'x-value', 'Full name': 'Other Person' } }, { allowError: true });
    assert.deepEqual([partial.passed, partial.fields.Missing.error.code, partial.fields['Full name'].value], [false, 'ELEMENT_NOT_FOUND', 'Other Person']);
  });
  await t.test('network_idle ignores connections that stay open', async () => {
    await js('fetch("/hang");new EventSource("/stream");1');
    const idle = await call('browser_wait', { tab_id, condition: 'network_idle', timeout_ms: 6000 });
    assert.ok(idle.ignored.some((item) => item.includes('/hang')));
  });
  await t.test('full page captures keep fixed bars out of the content', async () => {
    await js('scrollTo(0,700);1');
    const shot = await call('browser_screenshot', { tab_id, full_page: true });
    // Colours are compared loosely: Brave alters canvas readings on purpose.
    const rows = await js(`(async()=>{const i=await createImageBitmap(await (await fetch("data:image/png;base64,${shot.content[1].data}")).blob());const c=new OffscreenCanvas(i.width,i.height).getContext("2d");c.drawImage(i,0,0);const s=i.width/innerWidth;const out={red:[],blue:[],height:Math.round(i.height/s)};for(let y=0;y<i.height;y++){const [r,g,b]=c.getImageData(5,y,1,1).data;if(Math.abs(r-200)<4&&g<4&&b<4)out.red.push(y/s);if(Math.abs(b-200)<4&&g<4&&r<4)out.blue.push(y/s)}return [out.red[0],out.red.length,out.height-out.blue.at(-1),scrollY]})()`);
    assert.deepEqual([rows[0], rows[1] <= 41, rows[2] <= 2, rows[3]], [0, true, true, 700], JSON.stringify(rows));
    await act({ action: 'navigate', url: `${url}/slow` });
    const loaded = await call('browser_screenshot', { tab_id });
    assert.equal(await js('document.readyState'), 'complete'); assert.equal(JSON.parse(loaded.content[0].text).loading, undefined);
  });
  await t.test('tabs survive an extension reload', async () => {
    await call('browser_tab', { tab_id, action: 'keep_open' }); // also marks the session as done
    const taken = (await call('browser_open', { url: `${url}/taken` })).tab_id;
    await call('browser_wait', { tab_id: taken, text: 'Browser fixture' });
    const uid = (await call('browser_snapshot', { tab_id })).match(/\[(e\w+)\]/)[1];
    // Unpacked extensions only come back from a reload in developer mode, as on a user's machine.
    const { targetId } = await cdp.send('Target.createTarget', { url: 'chrome://extensions' });
    const { sessionId: settings } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await poll(async () => (await cdp.send('Runtime.evaluate', { expression: 'new Promise((done)=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true},()=>done(true)))', awaitPromise: true, returnByValue: true }, settings)).result.value);
    await cdp.send('Runtime.evaluate', { expression: 'chrome.runtime.reload()' }, sessionId).catch(() => {});
    await sleep(700);
    // The user takes one tab out of its group before the agent comes back.
    const worker = await poll(async () => (await cdp.send('Target.getTargets')).targetInfos.find((item) => item.type === 'service_worker' && item.url.includes('moeakdbeadbeajkbhlgeaedheligngpe')), 15000);
    const { sessionId: fresh } = await cdp.send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
    await cdp.send('Runtime.evaluate', { expression: `chrome.tabs.ungroup(${taken})`, awaitPromise: true }, fresh);
    await poll(async () => (await call('browser_status')).connected, 30000);
    assert.equal((await call('browser_tabs')).find((item) => item.tab_id === tab_id)?.owned_by_me, true);
    assert.equal((await act({ action: 'click', uid }, { allowError: true })).code, 'STALE_TARGET');
    await act({ action: 'click', selector: '#click' });
    await call('browser_open', { url }); // rewrites the registry
    const saved = await cdp.send('Runtime.evaluate', { expression: 'chrome.storage.session.get(null).then((all)=>JSON.stringify(all.braveDebuggerTabRegistry))', awaitPromise: true, returnByValue: true }, fresh);
    assert.equal(JSON.parse(saved.result.value)[tab_id].sessionDone, true);
    const lost = await act({ tab_id: taken, action: 'click', selector: '#click' }, { allowError: true });
    assert.equal(lost.code, 'TAB_NOT_OWNED'); assert.match(lost.message, /reloaded/);
  });
});
