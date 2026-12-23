import { createPopupTracker, findSource } from './popups.js';
import {
  GROUP_COLOR_HEX,
  ensureTabGroup,
  findTabGroupByTitle,
  groupColorForTitle,
} from './grouping.js';
import { createController, failure } from './controller.js';
import { noteDuration, setActivityOverlay, showNote } from './pointer.js';
import { createActivity } from './activity.js';

const BRIDGE_URL = 'ws://127.0.0.1:47651/bridge';
const OWNED_TABS_KEY = 'braveDebuggerOwnedTabIds';
const TAB_REGISTRY_KEY = 'braveDebuggerTabRegistry';
const TAB_BACKUP_KEY = 'glintTabBackup'; // session storage is erased when the extension reloads
const LOST_TABS_KEY = 'glintLostTabs';
const GROUP_STATE_KEY = 'braveDebuggerTabGroup';
const NATIVE_HOST_NAME = 'com.glint.mcp';
const LEGACY_NATIVE_HOST_NAME = 'com.bravedebugger.mcp';
const DEFAULT_GROUP_TITLE = 'AI';
const MAX_CAPTURE_ITEMS = 150;

let bridgeSocket = null;
let bridgeConnecting = false;
let reconnectTimer = null;
let reconnectDelay = 1000;
let tabRegistry = null;
let registryLoading = null;
let lostTabs = {}; // tab -> group it was in when the extension reloaded
let restoredTabs = [];
let paired = false;
let pairingError = null;
const attachedTabIds = new Set();
const consoleBuffers = new Map();
const networkBuffers = new Map();
const activity = createActivity({ storage: chrome.storage.session });
const recentNotes = new Map(); // tab -> last comment, shown again if a navigation wipes it
let pick = null; // element picker in progress: { tabId, timer }
let picked = null; // last picked element, waiting for the user's comment

function socketIsOpen() {
  return paired && bridgeSocket?.readyState === WebSocket.OPEN;
}

function safePageUrl(value) {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    for (const key of [...url.searchParams.keys()]) {
      if (/token|secret|auth|password|passwd|session|credential|api[_-]?key|code/i.test(key)) {
        url.searchParams.set(key, '[redacted]');
      }
    }
    url.hash = ''; url.username = ''; url.password = '';
    return url.href;
  } catch {
    return null;
  }
}

function navigationUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only HTTP and HTTPS URLs are supported.');
  }
  return url.href;
}

function redactText(value) {
  return String(value ?? '')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/((?:token|secret|password|passwd|authorization|api[_-]?key)\s*[:=]\s*)[^&\s,;]+/gi, '$1[redacted]')
    .slice(0, 2000);
}

// Tabs that were ours before the extension reloaded. Only those still in their group come back: leaving it is how a user takes a tab.
async function restoreRegistry(liveTabs) {
  const { [TAB_BACKUP_KEY]: backup } = await chrome.storage.local.get(TAB_BACKUP_KEY);
  if (!backup || typeof backup !== 'object') return null;
  const titles = new Map((await chrome.tabGroups.query({})).map((group) => [group.id, (group.title || '').trim()]));
  const live = new Map(liveTabs.map((tab) => [tab.id, tab]));
  const kept = {};
  for (const [id, meta] of Object.entries(backup)) {
    const tab = live.get(Number(id));
    if (!tab || !meta?.groupTitle) continue;
    if (titles.get(tab.groupId) === meta.groupTitle) kept[id] = meta; else lostTabs[id] = meta.groupTitle;
  }
  restoredTabs = Object.keys(kept).map(Number);
  await chrome.storage.session.set({ [TAB_REGISTRY_KEY]: kept, [LOST_TABS_KEY]: lostTabs });
  return kept;
}

async function loadTabRegistry() {
  if (!registryLoading) {
    registryLoading = (async () => {
      const stored = await chrome.storage.session.get([TAB_REGISTRY_KEY, OWNED_TABS_KEY, LOST_TABS_KEY]);
      lostTabs = stored[LOST_TABS_KEY] || {};
      const liveTabs = await chrome.tabs.query({});
      const liveIds = new Set(liveTabs.map((tab) => tab.id));
      const map = new Map();

      const rawRegistry = stored[TAB_REGISTRY_KEY] ?? await restoreRegistry(liveTabs);
      if (rawRegistry && typeof rawRegistry === 'object') {
        for (const [rawId, meta] of Object.entries(rawRegistry)) {
          const tabId = Number(rawId);
          if (liveIds.has(tabId) && meta && typeof meta === 'object') {
            map.set(tabId, {
              ownerClientId: meta.ownerClientId || null,
              groupTitle: meta.groupTitle || DEFAULT_GROUP_TITLE,
              groupColor: meta.groupColor || groupColorForTitle(meta.groupTitle || DEFAULT_GROUP_TITLE),
              keepOpen: Boolean(meta.keepOpen),
              sessionDone: Boolean(meta.sessionDone),
              createdAt: meta.createdAt || Date.now(),
            });
          }
        }
      }

      const legacyIds = Array.isArray(stored[OWNED_TABS_KEY]) ? stored[OWNED_TABS_KEY] : [];
      for (const rawId of legacyIds) {
        const tabId = Number(rawId);
        if (liveIds.has(tabId) && !map.has(tabId)) {
          map.set(tabId, {
            ownerClientId: null,
            groupTitle: DEFAULT_GROUP_TITLE,
            groupColor: 'blue',
            keepOpen: false,
            createdAt: Date.now(),
          });
        }
      }

      tabRegistry = map;
      return tabRegistry;
    })().catch((error) => {
      registryLoading = null;
      throw error;
    });
  }
  return registryLoading;
}

async function saveTabRegistry() {
  const reg = await loadTabRegistry();
  const obj = {};
  for (const [tabId, meta] of reg.entries()) obj[String(tabId)] = meta;
  await chrome.storage.session.set({
    [TAB_REGISTRY_KEY]: obj,
    [OWNED_TABS_KEY]: [...reg.keys()],
  });
  await chrome.storage.local.set({ [TAB_BACKUP_KEY]: obj });
}

function groupStorageKey(title) {
  return `${GROUP_STATE_KEY}:${title}`;
}

async function ensureNativePairingToken() {
  const stored = await chrome.storage.local.get('pairingToken');
  if (typeof stored.pairingToken === 'string' && stored.pairingToken.length >= 16) {
    return stored.pairingToken;
  }
  if (typeof chrome.runtime?.sendNativeMessage !== 'function') return '';
  for (const hostName of [NATIVE_HOST_NAME, LEGACY_NATIVE_HOST_NAME]) {
    try {
      const response = await chrome.runtime.sendNativeMessage(hostName, { action: 'get_token' });
      const token = typeof response?.token === 'string' ? response.token.trim() : '';
      if (token.length >= 16) {
        // The user may have paired by hand while the host was answering.
        const { pairingToken: manual } = await chrome.storage.local.get('pairingToken');
        if (typeof manual === 'string' && manual.length >= 16) return manual;
        await chrome.storage.local.set({ pairingToken: token });
        return token;
      }
    } catch {
      // Try next host or fall back to manual popup pairing.
    }
  }
  return '';
}

const QUIET_METHODS = new Set(['status', 'tabs', 'downloads', 'console', 'network', 'cleanup']);
async function handleRequest(method, params, meta) {
  if (method === 'control') return controller.control(params.action, { clientId: meta.client_id });
  if (method === 'cancel') return controller.cancelCall(meta.client_id, params.call_id);
  if (method === 'client_disconnected') return handleClientDisconnected(params.client_id || meta.client_id);
  const run = () => ['status', 'tabs', 'downloads', 'dialog'].includes(method)
    ? handleBrowserRequest(method, params, undefined, meta)
    : controller.queue(method, params, (check) => handleBrowserRequest(method, params, check, meta), meta);
  if (QUIET_METHODS.has(method)) return run();
  const started = Date.now();
  const record = async (status, tabId, code) => {
    const reg = await loadTabRegistry();
    await activity.add({
      client_id: meta.client_id, tab_id: tabId ?? null, group: reg.get(tabId)?.groupTitle || params.group || null,
      method, action: params.action || null, steps: params.steps?.length,
      target: params.name || params.selector || params.role ? redactText(params.name || params.selector || params.role).slice(0, 60) : null,
      status, code, ms: Date.now() - started,
    });
  };
  try {
    const result = await run();
    await record(result?.dialog ? 'dialog' : result?.passed === false ? 'failed' : 'ok', params.tab_id ?? result?.tab_id).catch(() => {});
    return result;
  } catch (error) {
    await record('error', params.tab_id, error.code || 'BROWSER_ERROR').catch(() => {});
    throw error;
  }
}

async function notesEnabled() { return (await chrome.storage.local.get('agentNotes')).agentNotes !== false; }

async function displayNote(tabId, text) {
  if (controller.dialogs.has(tabId) || !(await notesEnabled())) return;
  const overlay = await getTabOverlay(tabId);
  await showNote(chrome.debugger, tabId, text, { colorHex: overlay.colorHex, title: overlay.groupTitle });
}

async function announce(tabId, note, clientId) {
  const text = redactText(note).replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!text) return;
  recentNotes.set(tabId, { text, until: Date.now() + noteDuration(text) });
  const reg = await loadTabRegistry();
  await activity.add({ client_id: clientId, tab_id: tabId, group: reg.get(tabId)?.groupTitle || null, note: text });
  // A comment must never make the action it describes fail.
  try { await ensureDebugger(tabId); await displayNote(tabId, text); } catch {}
}

function scheduleReconnect(delay = reconnectDelay) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectBridge();
  }, delay);
  reconnectDelay = Math.min(Math.max(delay * 1.7, 1000), 30000);
}

function connectBridge() {
  if (bridgeConnecting || bridgeSocket?.readyState === WebSocket.OPEN) return;
  bridgeConnecting = true;
  try {
    const socket = new WebSocket(BRIDGE_URL);
    bridgeSocket = socket;
    socket.addEventListener('open', async () => {
      const pairingToken = await ensureNativePairingToken();
      if (bridgeSocket !== socket || socket.readyState !== WebSocket.OPEN) return;
      bridgeConnecting = false;
      reconnectDelay = 1000;
      socket.send(JSON.stringify({
        type: 'hello', token: pairingToken,
        version: chrome.runtime.getManifest().version,
        userAgent: navigator.userAgent,
      }));
      socket.heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'heartbeat' }));
      }, 20000);
    });
    socket.addEventListener('message', async (event) => {
      if (bridgeSocket !== socket) return;
      let request;
      try {
        request = JSON.parse(event.data);
      } catch {
        return;
      }
      if (request.type === 'hello_ack') { paired = true; pairingError = null; return; }
      if (request.type !== 'request' || typeof request.requestId !== 'string') return;
      const { _call_id: callId, _agent: agent, ...params } = request.params || {};
      const meta = { client_id: request.client_id || null, call_id: callId || null };
      let messages = [];
      try {
        if (request.method !== 'client_disconnected') await activity.seeAgent(meta.client_id, agent);
        let result = await handleRequest(request.method, params, meta);
        if (meta.client_id && result && typeof result === 'object' && !Array.isArray(result) && !['control', 'cancel', 'client_disconnected'].includes(request.method)) {
          messages = await activity.take(meta.client_id);
          if (messages.length) result = { ...result, user_messages: messages };
        }
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'response', requestId: request.requestId, result }));
        else if (messages.length) await activity.put(meta.client_id, messages);
      } catch (error) {
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'response', requestId: request.requestId, error: { code: error.code || 'BROWSER_ERROR', message: redactText(error.message) } }));
        }
      }
    });
    socket.addEventListener('close', (event) => {
      clearInterval(socket.heartbeat);
      if (bridgeSocket !== socket) return;
      const wasPaired = paired; paired = false;
      pairingError = event.code === 1008 ? 'Pairing required: run glint setup or enter the local token.' : event.code === 1013 ? 'Another browser is already connected.' : null;
      if (wasPaired) controller.cancelAll().catch(() => {}); // nobody is waiting for these results any more
      bridgeConnecting = false;
      clearInterval(socket.heartbeat);
      if (bridgeSocket === socket) bridgeSocket = null;
      scheduleReconnect();
    });
    socket.addEventListener('error', () => {
      if (bridgeSocket !== socket) return;
      bridgeConnecting = false;
      if (bridgeSocket === socket) bridgeSocket = null;
      try { socket.close(); } catch {}
      scheduleReconnect();
    });
  } catch {
    bridgeConnecting = false;
    scheduleReconnect();
  }
}

function reconnectNow() {
  const previous = bridgeSocket;
  bridgeSocket = null; paired = false; bridgeConnecting = false;
  clearTimeout(reconnectTimer);
  if (previous) { clearInterval(previous.heartbeat); previous.close(); }
  connectBridge();
}

function safeHeaders(headers = {}) {
  return Object.fromEntries(Object.entries(headers).map(([key, value]) => [key, /cookie|authorization|token|secret|api.?key/i.test(key) ? '[redacted]' : redactText(value)]));
}

function addBounded(map, tabId, item, key = undefined) {
  const items = map.get(tabId) ?? [];
  if (key !== undefined) {
    const index = items.findIndex((entry) => entry.requestId === key);
    if (index >= 0) items[index] = { ...items[index], ...item };
    else items.push(item);
  } else {
    items.push(item);
  }
  if (items.length > MAX_CAPTURE_ITEMS) items.splice(0, items.length - MAX_CAPTURE_ITEMS);
  map.set(tabId, items);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  const tabId = source.tabId;
  if (!Number.isInteger(tabId)) return;
  if (method === 'Runtime.consoleAPICalled') {
    const args = (params.args || []).map((item) => item.value ?? item.description ?? item.type ?? '').join(' ');
    addBounded(consoleBuffers, tabId, {
      level: params.type || 'log',
      text: redactText(args),
      timestamp: params.timestamp || Date.now(),
    });
  } else if (method === 'Runtime.exceptionThrown') {
    addBounded(consoleBuffers, tabId, {
      level: 'error',
      text: redactText(params.exceptionDetails?.text || params.exceptionDetails?.exception?.description || 'JavaScript exception'),
      timestamp: params.timestamp || Date.now(),
    });
  } else if (method === 'Network.requestWillBeSent') {
    addBounded(networkBuffers, tabId, {
      requestId: params.requestId,
      url: safePageUrl(params.request?.url) || '[non-web URL] ',
      method: params.request?.method || 'GET',
      resourceType: params.type || null,
      session_id: source.sessionId,
      request_headers: safeHeaders(params.request?.headers),
      status: null,
      error: null,
      timestamp: params.timestamp || null,
    }, params.requestId);
  } else if (method === 'Network.responseReceived') {
    addBounded(networkBuffers, tabId, {
      requestId: params.requestId,
      url: safePageUrl(params.response?.url) || '[non-web URL]',
      status: params.response?.status ?? null,
      mimeType: params.response?.mimeType || null,
      response_headers: safeHeaders(params.response?.headers),
      fromDiskCache: Boolean(params.response?.fromDiskCache),
    }, params.requestId);
  } else if (method === 'Network.loadingFailed') {
    addBounded(networkBuffers, tabId, {
      requestId: params.requestId,
      error: redactText(params.errorText || 'Network request failed'),
      canceled: Boolean(params.canceled),
    }, params.requestId);
  }
});

chrome.debugger.onDetach.addListener((source) => {
  if (Number.isInteger(source.tabId)) attachedTabIds.delete(source.tabId);
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const reg = await loadTabRegistry();
  reg.delete(tabId);
  await saveTabRegistry();
  attachedTabIds.delete(tabId);
  recentNotes.delete(tabId);
  if (pick?.tabId === tabId) stopPick().catch(() => {});
  consoleBuffers.delete(tabId);
  networkBuffers.delete(tabId);
});

async function requireTab(tabId, allowExisting = false) {
  if (!Number.isInteger(tabId)) throw new Error('tab_id must be an integer.');
  const find = () => chrome.tabs.get(tabId).catch(() => { throw failure('TAB_NOT_FOUND', 'This tab is closed. Open the page again with browser_open.'); });
  let tab = await find();
  // A tab that was just opened has no address until its first response arrives.
  for (const until = Date.now() + 5000; !safePageUrl(tab.url) && safePageUrl(tab.pendingUrl) && Date.now() < until; tab = await find()) await new Promise((resolve) => setTimeout(resolve, 50));
  const url = safePageUrl(tab.url);
  if (!url) throw new Error('Only HTTP and HTTPS tabs are supported.');
  const reg = await loadTabRegistry();
  const meta = reg.get(tabId);
  const isOwned = Boolean(meta);
  if (isOwned) {
    await ensureTabGroup({
      api: chrome,
      tabId,
      windowId: tab.windowId,
      storageKey: groupStorageKey(meta.groupTitle),
      title: meta.groupTitle,
      color: meta.groupColor,
    });
  }
  if (!isOwned && !allowExisting) {
    throw failure('TAB_NOT_OWNED', lostTabs[tabId]
      ? `The extension was reloaded and this tab was no longer in its group "${lostTabs[tabId]}", so the user may have taken it. Ask the user before adopting it.`
      : 'This tab was not opened by Glint. If the user asked you to use it, adopt it with browser_tab first.');
  }
  return { ...tab, safeUrl: url, mcpOwned: isOwned, meta };
}

async function ensureDebugger(tabId) {
  if (!attachedTabIds.has(tabId)) {
    try { await chrome.debugger.sendCommand({ tabId }, 'Page.enable'); }
    catch { await chrome.debugger.attach({ tabId }, '1.3'); }
    await chrome.debugger.sendCommand({ tabId }, 'Page.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Runtime.enable');
    await chrome.debugger.sendCommand({ tabId }, 'DOM.enable');
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable', { maxTotalBufferSize: 8_000_000, maxResourceBufferSize: 2_000_000 });
    attachedTabIds.add(tabId);
  }
}

async function followActions() {
  return (await chrome.storage.local.get('followActions')).followActions === true;
}

async function activityGlowEnabled() {
  const stored = await chrome.storage.local.get('activityGlow');
  return stored.activityGlow !== false;
}

async function autoCloseEnabled() {
  const stored = await chrome.storage.local.get('autoCloseOnDisconnect');
  return stored.autoCloseOnDisconnect !== false;
}

async function getTabOverlay(tabId) {
  const reg = await loadTabRegistry();
  const meta = reg.get(tabId);
  const groupTitle = meta?.groupTitle || DEFAULT_GROUP_TITLE;
  const groupColor = meta?.groupColor || groupColorForTitle(groupTitle);
  const holdSession = Boolean(meta && meta.ownerClientId && !meta.sessionDone);
  return {
    groupTitle,
    groupColor,
    colorHex: GROUP_COLOR_HEX[groupColor] || '#3b82f6',
    glowEnabled: await activityGlowEnabled(),
    holdSession,
  };
}

async function listActiveGroups() {
  const reg = await loadTabRegistry();
  const groups = await chrome.tabGroups.query({}).catch(() => []);
  const tabs = await chrome.tabs.query({});
  const ownedGroups = new Map();
  for (const tab of tabs) {
    const meta = reg.get(tab.id);
    if (!meta) continue;
    const title = meta.groupTitle || DEFAULT_GROUP_TITLE;
    const entry = ownedGroups.get(title) || {
      title,
      color: meta.groupColor || groupColorForTitle(title),
      color_hex: GROUP_COLOR_HEX[meta.groupColor] || '#3b82f6',
      group_id: Number.isInteger(tab.groupId) && tab.groupId >= 0 ? tab.groupId : null,
      tab_count: 0,
    };
    entry.tab_count++;
    if (!entry.group_id && Number.isInteger(tab.groupId) && tab.groupId >= 0) entry.group_id = tab.groupId;
    ownedGroups.set(title, entry);
  }
  for (const g of groups) {
    if (ownedGroups.has(g.title)) ownedGroups.get(g.title).group_id = g.id;
  }
  return [...ownedGroups.values()];
}

async function getStatus(clientId = null) {
  const reg = await loadTabRegistry();
  const groups = await listActiveGroups();
  const primary = groups[0] || null;
  return {
    connected: socketIsOpen(),
    extensionVersion: chrome.runtime.getManifest().version,
    ownedTabCount: reg.size,
    tabGroup: primary ? { id: primary.group_id, title: primary.title, windowId: null } : null,
    groups,
    browser: navigator.userAgent,
    ...controller.status(clientId),
    recordings: controller.recordings(),
    dialogs: [...controller.dialogs].map(([tab_id, dialog]) => ({ tab_id, ...dialog })),
    pairingError,
    follow_actions: await followActions(),
    activity_glow: await activityGlowEnabled(),
    agent_notes: await notesEnabled(),
    auto_close_on_disconnect: await autoCloseEnabled(),
  };
}

async function listTabs(includeExisting = false, clientId = null) {
  const reg = await loadTabRegistry();
  const [tabs, groups] = await Promise.all([
    chrome.tabs.query({}),
    chrome.tabGroups.query({}),
  ]);
  const groupMap = new Map(groups.map((group) => [group.id, group]));
  return tabs
    .filter((tab) => safePageUrl(tab.url) && (includeExisting || reg.has(tab.id)))
    .map((tab) => {
      const meta = reg.get(tab.id);
      const groupObj = Number.isInteger(tab.groupId) && tab.groupId >= 0 ? groupMap.get(tab.groupId) : null;
      return {
        tab_id: tab.id,
        title: redactText(tab.title || '').slice(0, 300),
        url: safePageUrl(tab.url),
        active: Boolean(tab.active),
        mcp_owned: Boolean(meta),
        owned_by_me: Boolean(meta && clientId && meta.ownerClientId === clientId),
        owner_client_id: meta?.ownerClientId || null,
        keep_open: Boolean(meta?.keepOpen),
        group_id: groupObj ? groupObj.id : null,
        group_title: groupObj ? (groupObj.title || '') : (meta?.groupTitle || null),
        group_color: groupObj ? groupObj.color : (meta?.groupColor || null),
      };
    });
}

async function openTab(params, clientId = null) {
  const targetUrl = navigationUrl(params.url);
  const active = (params.active !== false) && await followActions();
  const groupTitle = String(params.group || DEFAULT_GROUP_TITLE).trim().slice(0, 64) || DEFAULT_GROUP_TITLE;
  const groupColor = params.color || groupColorForTitle(groupTitle);
  const keepOpen = Boolean(params.keep_open);
  const reg = await loadTabRegistry();

  if (params.reuse) {
    const tabs = await chrome.tabs.query({});
    const candidate = tabs.find((tab) => {
      const meta = reg.get(tab.id);
      return meta && meta.groupTitle === groupTitle && (!meta.ownerClientId || !clientId || meta.ownerClientId === clientId);
    });
    if (candidate) {
      await chrome.tabs.update(candidate.id, { url: targetUrl, ...(active ? { active: true } : {}) });
      const groupId = await ensureTabGroup({
        api: chrome,
        tabId: candidate.id,
        windowId: candidate.windowId,
        storageKey: groupStorageKey(groupTitle),
        title: groupTitle,
        color: groupColor,
      });
      reg.set(candidate.id, {
        ownerClientId: clientId || reg.get(candidate.id)?.ownerClientId || null,
        groupTitle,
        groupColor,
        keepOpen: keepOpen || Boolean(reg.get(candidate.id)?.keepOpen),
        sessionDone: false,
        createdAt: reg.get(candidate.id)?.createdAt || Date.now(),
      });
      await saveTabRegistry();
      return {
        tab_id: candidate.id,
        title: candidate.title || '',
        url: safePageUrl(targetUrl),
        mcp_owned: true,
        reused: true,
        group_id: groupId,
        group_title: groupTitle,
        group_color: groupColor,
        keep_open: keepOpen,
      };
    }
  }

  const existingGroup = await findTabGroupByTitle(chrome, groupTitle);
  const tab = await chrome.tabs.create({
    url: targetUrl,
    active,
    ...(existingGroup ? { windowId: existingGroup.windowId } : {}),
  });
  try {
    const groupId = await ensureTabGroup({
      api: chrome,
      tabId: tab.id,
      windowId: tab.windowId,
      storageKey: groupStorageKey(groupTitle),
      title: groupTitle,
      color: groupColor,
    });
    reg.set(tab.id, {
      ownerClientId: clientId,
      groupTitle,
      groupColor,
      keepOpen,
      sessionDone: false,
      createdAt: Date.now(),
    });
    await saveTabRegistry();
    return {
      tab_id: tab.id,
      title: tab.title || '',
      url: safePageUrl(tab.url) || safePageUrl(targetUrl),
      mcp_owned: true,
      reused: false,
      group_id: groupId,
      group_title: groupTitle,
      group_color: groupColor,
      keep_open: keepOpen,
    };
  } catch (error) {
    await chrome.tabs.remove(tab.id).catch(() => {});
    throw new Error(`Opened the tab but could not add it to the MCP group: ${error.message}`);
  }
}

async function closeGroupTabs(groupTitle) {
  const clean = String(groupTitle || DEFAULT_GROUP_TITLE).trim();
  const reg = await loadTabRegistry();
  const tabs = await chrome.tabs.query({});
  const groups = await chrome.tabGroups.query({}).catch(() => []);
  const matchingGroupIds = new Set(groups.filter((g) => (g.title || '').trim() === clean).map((g) => g.id));
  const toClose = tabs.filter((t) => reg.has(t.id) && (reg.get(t.id).groupTitle === clean || matchingGroupIds.has(t.groupId))).map((t) => t.id);
  if (toClose.length) await chrome.tabs.remove(toClose).catch(() => {});
  for (const id of toClose) reg.delete(id);
  await saveTabRegistry();
  return { group: clean, closed: toClose.length, closed_tab_ids: toClose };
}

async function closeMineTabs(clientId) {
  if (!clientId) return { closed: 0, closed_tab_ids: [] };
  const reg = await loadTabRegistry();
  const toClose = [];
  for (const [tabId, meta] of reg.entries()) {
    if (meta.ownerClientId === clientId) toClose.push(tabId);
  }
  if (toClose.length) await chrome.tabs.remove(toClose).catch(() => {});
  for (const id of toClose) reg.delete(id);
  await saveTabRegistry();
  return { closed: toClose.length, closed_tab_ids: toClose };
}

async function handleClientDisconnected(clientId) {
  if (!clientId) return { closed: 0, skipped: true };
  await controller.forgetClient(clientId);
  await activity.forgetAgent(clientId);
  const reg = await loadTabRegistry();
  const shouldAutoClose = await autoCloseEnabled();
  const toClose = [];
  const toRelease = [];
  for (const [tabId, meta] of reg.entries()) {
    if (meta.ownerClientId !== clientId) continue;
    if (shouldAutoClose && !meta.keepOpen) {
      toClose.push(tabId);
    } else {
      meta.sessionDone = true;
      toRelease.push(tabId);
    }
  }
  if (toClose.length) await chrome.tabs.remove(toClose).catch(() => {});
  for (const id of toClose) reg.delete(id);
  for (const tabId of toRelease) {
    if (!attachedTabIds.has(tabId)) continue;
    const overlay = await getTabOverlay(tabId);
    await setActivityOverlay(chrome.debugger, tabId, {
      active: false,
      mode: 'done',
      label: `${overlay.groupTitle || 'AI'} · done`,
      colorHex: overlay.colorHex,
      glowEnabled: overlay.glowEnabled !== false,
      fadeAfterMs: 1400,
    }).catch(() => {});
  }
  await saveTabRegistry();
  return { closed: toClose.length, closed_tab_ids: toClose };
}

async function finishSessionTabs(clientId) {
  const reg = await loadTabRegistry();
  let changed = false;
  for (const [tabId, meta] of reg.entries()) {
    if (meta.sessionDone || (clientId !== undefined && meta.ownerClientId !== clientId)) continue;
    meta.sessionDone = true;
    changed = true;
    if (!attachedTabIds.has(tabId)) continue;
    const overlay = await getTabOverlay(tabId);
    await setActivityOverlay(chrome.debugger, tabId, {
      active: false,
      mode: 'done',
      label: `${overlay.groupTitle || 'AI'} · done`,
      colorHex: overlay.colorHex,
      glowEnabled: overlay.glowEnabled !== false,
      fadeAfterMs: 1400,
    }).catch(() => {});
  }
  if (changed) await saveTabRegistry();
}

async function setKeepOpen(tabId, keepOpen) {
  const reg = await loadTabRegistry();
  const meta = reg.get(tabId);
  if (!meta) throw failure('TAB_NOT_OWNED', 'Tab is not owned by MCP.');
  meta.keepOpen = Boolean(keepOpen);
  if (meta.keepOpen) meta.sessionDone = true;
  await saveTabRegistry();
  return { tab_id: tabId, keep_open: meta.keepOpen };
}

async function consoleForTab(params) {
  const tab = await requireTab(params.tab_id, params.allow_existing);
  await ensureDebugger(tab.id);
  const items = consoleBuffers.get(tab.id) || [];
  const limit = Math.max(1, Math.min(100, Number(params.limit) || 40));
  const result = items.filter((item) => (!params.filter || JSON.stringify(item).includes(params.filter)) && (!params.level || item.level === params.level) && (params.status === undefined || item.status === params.status)).slice(-limit);
  if (params.clear) consoleBuffers.set(tab.id, []);
  return { tab_id: tab.id, entries: result };
}

async function networkForTab(params) {
  const tab = await requireTab(params.tab_id, params.allow_existing);
  await ensureDebugger(tab.id);
  const items = networkBuffers.get(tab.id) || [];
  const limit = Math.max(1, Math.min(100, Number(params.limit) || 40));
  const result = items.filter((item) => (!params.filter || JSON.stringify(item).includes(params.filter)) && (!params.level || item.level === params.level) && (params.status === undefined || item.status === params.status)).slice(-limit);
  if (params.clear) networkBuffers.set(tab.id, []);
  return { tab_id: tab.id, requests: result.map(({ request_headers, response_headers, ...item }) => ({ ...item, ...(params.include_headers ? { request_headers, response_headers } : {}) })), note: 'Use browser_network_body for explicit response content.' };
}

async function adoptTab(tabId, clientId = null, group = null) {
  const tab = await chrome.tabs.get(tabId);
  if (!safePageUrl(tab.url)) throw failure('UNSUPPORTED_URL', 'Only HTTP and HTTPS tabs can be adopted.');
  const groupTitle = String(group || DEFAULT_GROUP_TITLE).trim() || DEFAULT_GROUP_TITLE;
  const groupColor = groupColorForTitle(groupTitle);
  await ensureTabGroup({
    api: chrome,
    tabId,
    windowId: tab.windowId,
    storageKey: groupStorageKey(groupTitle),
    title: groupTitle,
    color: groupColor,
  });
  const reg = await loadTabRegistry();
  reg.set(tabId, {
    ownerClientId: clientId,
    groupTitle,
    groupColor,
    keepOpen: true,
    sessionDone: false,
    createdAt: Date.now(),
  });
  await saveTabRegistry();
}

const controller = createController({
  api: chrome,
  requireTab,
  ensureDebugger,
  adopt: adoptTab,
  followActions,
  getTabOverlay,
  tabLifecycle: {
    closeGroup: closeGroupTabs,
    closeMine: closeMineTabs,
    setKeepOpen,
    finishSession: finishSessionTabs,
  },
  diagnostics: (method, params) => method === 'network' ? networkForTab(params) : consoleForTab(params),
  sanitize: redactText,
  onNote: announce,
  messages: { has: activity.hasMessages },
  uidEpoch: async () => {
    // Service workers restart; a new epoch keeps old uids from matching new elements.
    // Kept in local storage because it must also survive a reload of the extension.
    const { glintUidEpoch = 0 } = await chrome.storage.local.get('glintUidEpoch');
    await chrome.storage.local.set({ glintUidEpoch: (glintUidEpoch + 1) % 1000 });
    return glintUidEpoch;
  },
});

const HIGHLIGHT = { showInfo: true, contentColor: { r: 59, g: 130, b: 246, a: 0.25 }, borderColor: { r: 59, g: 130, b: 246, a: 0.9 } };
async function stopPick() {
  if (!pick) return;
  const { tabId, timer } = pick; pick = null; clearTimeout(timer);
  controller.holdTab(tabId, false);
  for (const target of controller.targets(tabId)) {
    await chrome.debugger.sendCommand(target, 'Overlay.setInspectMode', { mode: 'none', highlightConfig: {} }).catch(() => {});
    await chrome.debugger.sendCommand(target, 'Overlay.disable').catch(() => {});
  }
}
async function startPick(tabId) {
  await stopPick();
  const tab = await requireTab(tabId); // sharing a tab is a separate, explicit step
  await ensureDebugger(tab.id);
  picked = null;
  controller.holdTab(tab.id, true); // keep agent clicks from being taken as the user's choice
  pick = { tabId: tab.id, timer: setTimeout(() => stopPick().catch(() => {}), 40000) };
  try {
    for (const target of controller.targets(tab.id)) {
      await chrome.debugger.sendCommand(target, 'DOM.enable');
      await chrome.debugger.sendCommand(target, 'Overlay.enable');
      await chrome.debugger.sendCommand(target, 'Overlay.setInspectMode', { mode: 'searchForNode', highlightConfig: HIGHLIGHT });
    }
  } catch (error) { await stopPick(); throw error; }
}
chrome.debugger.onEvent.addListener(async (source, method, params) => {
  if (method !== 'Overlay.inspectNodeRequested' || pick?.tabId !== source.tabId) return;
  await stopPick();
  try { picked = { tab_id: source.tabId, ...(await controller.describePicked(source.tabId, params.backendNodeId, source.sessionId)) }; }
  catch (error) { picked = { tab_id: source.tabId, error: redactText(error.message) }; }
});

// Requests from the extension's own pages (popup and side panel).
async function handlePanel(message) {
  if (message.type === 'panel-state') {
    const reg = await loadTabRegistry();
    const tab = Number.isInteger(message.tab_id) ? await chrome.tabs.get(message.tab_id).catch(() => null) : null;
    const meta = tab && reg.get(tab.id);
    const { entries, agents } = await activity.view();
    const owner = meta?.ownerClientId && agents[meta.ownerClientId] ? meta.ownerClientId : null;
    return { status: await getStatus(), entries, agents, picking: Boolean(pick), picked: picked?.tab_id === tab?.id ? picked : null,
      tab: tab && safePageUrl(tab.url) ? { id: tab.id, title: redactText(tab.title || ''), shared: Boolean(meta), owner } : null };
  }
  if (message.type === 'panel-share') {
    const { agents } = await activity.view();
    if (!agents[message.client_id]) throw new Error('That agent is no longer connected.');
    await adoptTab(message.tab_id, message.client_id, agents[message.client_id].group);
    return { ok: true };
  }
  if (message.type === 'panel-pick') { await startPick(message.tab_id); return { ok: true }; }
  if (message.type === 'panel-pick-cancel') { await stopPick(); picked = null; return { ok: true }; }
  if (message.type === 'panel-send') {
    const text = String(message.text || '').trim().slice(0, 1000);
    if (!text) throw new Error('Write a message.');
    const { agents } = await activity.view();
    if (!agents[message.client_id]) throw new Error('That agent is no longer connected.');
    const reg = await loadTabRegistry();
    // Without sharing, the agent gets the text but nothing about the page.
    const shared = Number.isInteger(message.tab_id) && reg.has(message.tab_id);
    const chosen = shared && picked?.tab_id === message.tab_id && picked.uid ? { uid: picked.uid, element: picked.element } : {};
    await activity.send(message.client_id, { text, ...(shared ? { tab_id: message.tab_id } : {}), ...chosen });
    await activity.add({ client_id: message.client_id, tab_id: shared ? message.tab_id : null, group: agents[message.client_id].group, from_user: true, note: redactText(text).slice(0, 200), target: chosen.element || null });
    picked = null;
    return { ok: true };
  }
  throw new Error('Unknown panel request.');
}
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'glint-panel') port.onDisconnect.addListener(() => stopPick().catch(() => {}));
});

const popups = createPopupTracker();
const isWorking = (tabId) => (controller.status().active_tasks || []).some((task) => task.tab_id === tabId);
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method === 'Page.windowOpen' && source.tabId && isWorking(source.tabId)) popups.opened(source.tabId, params.url);
});

chrome.tabs.onCreated.addListener(async (tab) => {
  const reported = tab.openerTabId && isWorking(tab.openerTabId) ? tab.openerTabId : null;
  const sourceTabId = popups.pending() ? await findSource(popups, tab, (id) => chrome.tabs.get(id).catch(() => null)) : reported;
  if (!sourceTabId) return;
  const reg = await loadTabRegistry();
  if (!reg.has(sourceTabId)) return;
  controller.noteNewTab(sourceTabId, tab.id);
  const parentMeta = reg.get(sourceTabId);
  reg.set(tab.id, {
    ownerClientId: parentMeta.ownerClientId,
    groupTitle: parentMeta.groupTitle,
    groupColor: parentMeta.groupColor,
    keepOpen: parentMeta.keepOpen,
    sessionDone: Boolean(parentMeta.sessionDone),
    createdAt: Date.now(),
  });
  await saveTabRegistry();
  await ensureTabGroup({
    api: chrome,
    tabId: tab.id,
    windowId: tab.windowId,
    storageKey: groupStorageKey(parentMeta.groupTitle),
    title: parentMeta.groupTitle,
    color: parentMeta.groupColor,
  }).catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status !== 'complete' || !attachedTabIds.has(tabId)) return;
  const note = recentNotes.get(tabId);
  if (note && note.until - Date.now() > 800) displayNote(tabId, note.text).catch(() => {});
  const activeTasks = controller.status().active_tasks || [];
  if (activeTasks.some((task) => task.tab_id === tabId)) return;
  const overlay = await getTabOverlay(tabId).catch(() => null);
  if (!overlay?.holdSession || overlay.glowEnabled === false) return;
  await setActivityOverlay(chrome.debugger, tabId, {
    active: false,
    mode: 'standby',
    label: `${overlay.groupTitle || 'AI'} · in session`,
    colorHex: overlay.colorHex,
    glowEnabled: true,
    fadeAfterMs: 0,
  }).catch(() => {});
});

async function handleBrowserRequest(method, params, check, meta = {}) {
  switch (method) {
    case 'status': return getStatus(meta.client_id);
    case 'tabs': return listTabs(Boolean(params.include_existing), meta.client_id);
    case 'open': {
      const opened = await openTab(params, meta.client_id);
      if (params.note) await announce(opened.tab_id, params.note, meta.client_id);
      return opened;
    }
    case 'console': return consoleForTab(params);
    case 'network': return networkForTab(params);
    default: return controller.dispatch(method, params, check, meta);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  if (String(message?.type).startsWith('panel-')) {
    handlePanel(message).then(sendResponse).catch((error) => sendResponse({ error: redactText(error.message) }));
    return true;
  }
  if (message?.type === 'bridge-preferences') {
    const patch = {};
    if (message.follow_actions !== undefined) patch.followActions = message.follow_actions === true;
    if (message.activity_glow !== undefined) patch.activityGlow = message.activity_glow !== false;
    if (message.agent_notes !== undefined) patch.agentNotes = message.agent_notes !== false;
    if (message.auto_close_on_disconnect !== undefined) patch.autoCloseOnDisconnect = message.auto_close_on_disconnect !== false;
    chrome.storage.local.set(patch).then(() => getStatus()).then(sendResponse);
    return true;
  }
  if (message?.type === 'bridge-status') {
    getStatus().then(sendResponse);
    return true;
  }
  if (message?.type === 'bridge-close-group') {
    closeGroupTabs(message.group).then(() => getStatus()).then(sendResponse);
    return true;
  }
  if (message?.type === 'bridge-control') {
    controller.control(message.action, { byUser: true }).then(sendResponse).catch((error) => sendResponse({ error: redactText(error.message) }));
    return true;
  }
  if (message?.type === 'bridge-pair') {
    chrome.storage.local.set({ pairingToken: String(message.token || '') }).then(() => {
      reconnectNow();
      sendResponse({ ok: true });
    });
    return true;
  }
  if (message?.type === 'bridge-reconnect') {
    reconnectNow();
    sendResponse({ ok: true });
  }
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('bridge-reconnect', { periodInMinutes: 0.5 });
  connectBridge();
});
chrome.runtime.onStartup.addListener(async () => {
  connectBridge();
  // A new browser session numbers its tabs again, so the backup may point at the user's own tabs.
  const reg = await loadTabRegistry();
  for (const id of restoredTabs) reg.delete(id);
  lostTabs = {}; restoredTabs = [];
  await chrome.storage.session.remove(LOST_TABS_KEY);
  await saveTabRegistry();
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'bridge-reconnect') connectBridge();
});

connectBridge();
