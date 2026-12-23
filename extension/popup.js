const status = document.querySelector('#status');

async function refresh() {
  try {
    const result = await chrome.runtime.sendMessage({ type: 'bridge-status' });
    const groupCount = Array.isArray(result.groups) ? result.groups.length : 0;
    status.textContent = result.connected
      ? `Connected · ${result.ownedTabCount} ${result.ownedTabCount === 1 ? 'tab' : 'tabs'} in ${groupCount} ${groupCount === 1 ? 'group' : 'groups'}`
      : result.pairingError || 'MCP server disconnected.';
    document.querySelector('#activity').textContent = result.stopped
      ? 'Execution stopped'
      : result.paused
        ? 'Execution paused'
        : result.current
          ? `${result.current.method} · tab ${result.current.tab_id ?? 'new'}`
          : 'Waiting for agent actions';
    document.querySelector('#follow-actions').checked = result.follow_actions === true;
    document.querySelector('#activity-glow').checked = result.activity_glow !== false;
    document.querySelector('#agent-notes').checked = result.agent_notes !== false;
    document.querySelector('#auto-close').checked = result.auto_close_on_disconnect !== false;

    const list = document.querySelector('#groups');
    list.replaceChildren();
    for (const group of result.groups || []) {
      const item = document.createElement('li');
      item.className = 'group-item';
      const label = document.createElement('span');
      label.className = 'group-label';
      const dot = document.createElement('span');
      dot.className = 'group-dot';
      dot.style.background = group.color_hex || '#3b82f6';
      const text = document.createElement('span');
      text.textContent = `${group.title} (${group.tab_count})`;
      label.append(dot, text);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'group-close';
      closeBtn.textContent = 'Close';
      closeBtn.addEventListener('click', async () => {
        await chrome.runtime.sendMessage({ type: 'bridge-close-group', group: group.title });
        await refresh();
      });
      item.append(label, closeBtn);
      list.appendChild(item);
    }
  } catch {
    status.textContent = 'Extension starting…';
  }
}

for (const action of ['pause', 'resume', 'stop']) {
  document.querySelector('#' + action).addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'bridge-control', action });
    await refresh();
  });
}

document.querySelector('#reconnect').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'bridge-reconnect' });
  await refresh();
});

document.querySelector('#pair-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = document.querySelector('#token');
  await chrome.runtime.sendMessage({ type: 'bridge-pair', token: input.value });
  input.value = '';
  await refresh();
});

document.querySelector('#follow-actions').addEventListener('change', async (event) => {
  await chrome.runtime.sendMessage({ type: 'bridge-preferences', follow_actions: event.target.checked });
  await refresh();
});
document.querySelector('#activity-glow').addEventListener('change', async (event) => {
  await chrome.runtime.sendMessage({ type: 'bridge-preferences', activity_glow: event.target.checked });
  await refresh();
});
document.querySelector('#agent-notes').addEventListener('change', async (event) => {
  await chrome.runtime.sendMessage({ type: 'bridge-preferences', agent_notes: event.target.checked });
  await refresh();
});
document.querySelector('#auto-close').addEventListener('change', async (event) => {
  await chrome.runtime.sendMessage({ type: 'bridge-preferences', auto_close_on_disconnect: event.target.checked });
  await refresh();
});

// sidePanel.open needs the click itself, so the window id is resolved beforehand.
let windowId = null;
chrome.windows.getCurrent().then((current) => { windowId = current.id; });
document.querySelector('#panel').addEventListener('click', async () => {
  try { await chrome.sidePanel.open({ windowId }); }
  catch { await chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html') }); }
  window.close();
});

refresh();
setInterval(refresh, 1000);
