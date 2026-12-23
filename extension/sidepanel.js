import { GROUP_COLOR_HEX, groupColorForTitle } from './grouping.js';
import { describeAction } from './labels.js';

const $ = (id) => document.getElementById(id);
const FAILURES = { error: 'did not finish', failed: 'did not pass', dialog: 'interrupted by a dialog' };
let currentTab = null;
let state = null;
let lastRender = '';

const request = async (message) => {
  const reply = await chrome.runtime.sendMessage(message);
  if (reply?.error) throw new Error(reply.error);
  return reply;
};

async function pageTab() {
  const isPage = (tab) => /^https?:/.test(tab.url || '');
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active && isPage(active)) return active.id;
  // Opened as a regular tab: talk about the page the user was on before.
  if (active?.url !== location.href) return null;
  const others = (await chrome.tabs.query({ currentWindow: true })).filter(isPage);
  return others.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0]?.id ?? null;
}

function options(select, items, keep) {
  const wanted = items.map(([value, label]) => `${value}\u0000${label}`).join('\u0001');
  if (select.dataset.items === wanted) return;
  select.dataset.items = wanted;
  select.replaceChildren(...items.map(([value, label]) => new Option(label, value)));
  if (items.some(([value]) => value === keep)) select.value = keep;
}

function entryNode(entry) {
  const item = document.createElement('li');
  if (entry.from_user) item.className = 'user';
  else if (entry.note) item.className = 'note';
  else if (entry.status === 'error' || entry.status === 'failed') item.className = 'error';
  const time = document.createElement('span'); time.className = 'time';
  time.textContent = new Date(entry.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const dot = document.createElement('span'); dot.className = 'dot';
  dot.style.background = GROUP_COLOR_HEX[groupColorForTitle(entry.group || 'AI')];
  dot.title = entry.group || '';
  const body = document.createElement('span'); body.className = 'entry';
  let text = entry.note;
  if (!text) {
    text = describeAction(entry);
    if (entry.steps) text += ` (${entry.steps} ${entry.steps === 1 ? 'step' : 'steps'})`;
    if (FAILURES[entry.status]) text += `: ${FAILURES[entry.status]}`;
  }
  const holder = entry.tab_id ? document.createElement('button') : document.createElement('span');
  holder.textContent = text;
  if (entry.tab_id) {
    holder.type = 'button'; holder.title = 'Go to tab';
    holder.addEventListener('click', async () => {
      try { const tab = await chrome.tabs.update(entry.tab_id, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); }
      catch { $('feedback').textContent = 'That tab is already closed.'; }
    });
  }
  body.append(holder);
  const detail = entry.from_user ? `You${entry.target ? ` · ${entry.target}` : ''}` : entry.code && entry.status === 'error' ? entry.code : '';
  if (detail) { const sub = document.createElement('span'); sub.className = 'sub'; sub.textContent = detail; body.append(sub); }
  item.append(time, dot, body);
  return item;
}

function render() {
  const { status, entries, agents, tab, picked, picking } = state;
  const held = status.paused || status.stopped;
  $('status').textContent = !status.connected ? 'MCP server disconnected' : status.stopped ? 'Execution stopped' : status.paused ? 'Execution paused' : status.recordings?.length ? 'Recording the screen' : status.current ? 'Agent working' : 'Waiting for an agent';
  $('toggle').textContent = held ? 'Resume' : 'Pause';
  $('stop').disabled = status.stopped;

  const groups = [...new Set(entries.map((entry) => entry.group).filter(Boolean))];
  options($('group'), [['', 'All'], ...groups.map((group) => [group, group])], $('group').value);
  const shown = entries.filter((entry) => !$('group').value || entry.group === $('group').value);
  const signature = `${$('group').value}|${shown.length}|${shown.at(-1)?.id}`;
  $('empty').hidden = shown.length > 0;
  $('timeline').hidden = shown.length === 0;
  if (signature !== lastRender) {
    lastRender = signature;
    const list = $('timeline');
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
    list.replaceChildren(...shown.map(entryNode));
    if (atEnd) list.scrollTop = list.scrollHeight;
  }

  const ids = Object.keys(agents);
  options($('agent'), ids.map((id) => [id, `${agents[id].name} · ${agents[id].group}`]), $('agent').value);
  $('agent-row').hidden = Boolean(tab?.owner) || ids.length < 2;
  const target = tab?.owner || $('agent').value;
  $('context').textContent = !ids.length ? 'No agent connected.'
    : tab?.owner ? `To ${agents[tab.owner].name}, about this tab.`
      : tab ? `To ${agents[target]?.name || 'the agent'}. This tab is not shared with it.`
        : `To ${agents[target]?.name || 'the agent'}. Open a web page to point at an element.`;
  $('send').disabled = !target;
  $('pick').disabled = !target || !tab;
  $('pick').textContent = picking ? 'Cancel selection' : !tab || tab.owner ? 'Point at element' : 'Share tab';
  $('picked').hidden = !picked;
  $('picked-label').textContent = picked?.element || picked?.error || '';
}

async function refresh() {
  try {
    currentTab = await pageTab();
    state = await request({ type: 'panel-state', tab_id: currentTab });
    render();
  } catch { $('status').textContent = 'Extension starting…'; }
}

const run = (action) => async (event) => {
  event?.preventDefault();
  $('feedback').textContent = '';
  try { await action(); } catch (error) { $('feedback').textContent = error.message; }
  await refresh();
};
const target = () => state?.tab?.owner || $('agent').value;

$('toggle').addEventListener('click', run(() => request({ type: 'bridge-control', action: state.status.paused || state.status.stopped ? 'resume' : 'pause' })));
$('stop').addEventListener('click', run(() => request({ type: 'bridge-control', action: 'stop' })));
$('group').addEventListener('change', render);
$('agent').addEventListener('change', render);
$('picked-clear').addEventListener('click', run(() => request({ type: 'panel-pick-cancel' })));
$('pick').addEventListener('click', run(async () => {
  if (state.picking) return request({ type: 'panel-pick-cancel' });
  // Sharing is its own click, so the user always knows when an agent gains access to a tab.
  if (!state.tab.owner) {
    const agent = state.agents[target()].name;
    await request({ type: 'panel-share', tab_id: currentTab, client_id: target() });
    $('feedback').textContent = `Tab shared with ${agent}.`;
    return null;
  }
  await request({ type: 'panel-pick', tab_id: currentTab });
  $('feedback').textContent = 'Click the element on the page.';
}));
$('composer').addEventListener('submit', run(async () => {
  await request({ type: 'panel-send', text: $('text').value, tab_id: currentTab, client_id: target() });
  $('text').value = '';
  $('feedback').textContent = 'Sent. The agent reads it on its next action.';
}));
$('text').addEventListener('keydown', (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) $('composer').requestSubmit(); });

chrome.runtime.connect({ name: 'glint-panel' }); // closing the panel cancels a pending selection
refresh();
setInterval(refresh, 1000);
