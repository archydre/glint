import { clickAt, movePointer, setActivityOverlay, showPointer } from './pointer.js';
import { runBatch } from './batch.js';
import { createReferences, createSnapshots, formatNode } from './snapshot.js';
import { pickNode } from './locator.js';
import { createRecorder } from './recorder.js';
import { describeAction } from './labels.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export function failure(code, message) { return Object.assign(new Error(message), { code }); }

const PAUSE_LIMIT_MS = 45000;
const RETRYABLE = new Set(['ELEMENT_NOT_FOUND', 'ELEMENT_NOT_VISIBLE', 'ELEMENT_OBSTRUCTED', 'ELEMENT_DISABLED', 'ELEMENT_MOVING']);
const DRAWING = new Set(['act', 'batch', 'screenshot', 'wait_for', 'record']);
const DIALOG_SAFE = new Set(['console', 'network']);

const ACTION_LABELS = {
  snapshot: 'lendo estrutura',
  act: 'interagindo',
  batch: 'executando lote',
  wait_for: 'aguardando página',
  assert: 'verificando',
  evaluate: 'executando script',
  extract: 'extraindo dados',
  storage: 'inspecionando storage',
  screenshot: 'capturando tela',
  emulate: 'emulando ambiente',
  network_mock: 'interceptando rede',
  cdp: 'executando CDP',
};

export function createController({
  api,
  requireTab,
  ensureDebugger,
  adopt,
  diagnostics,
  tabLifecycle = {},
  getTabOverlay = async () => ({ groupTitle: 'AI', colorHex: '#3b82f6', glowEnabled: true }),
  followActions = async () => false,
  sanitize = String,
  uidEpoch,
  onNote = () => {},
  messages = { has: () => false },
}) {
  const references = createReferences({ uidEpoch });
  const sessions = new Map();
  const contexts = new Map();
  const rules = new Map();
  const changedTabs = new Map(); // tab -> client that last touched it
  const downloads = new Map();
  const dialogs = new Map();
  const pendingDownloadUrls = new Map();
  const inflightRequests = new Map();
  const lastNetworkActivity = new Map();
  let lastCleanup = null;
  const heldKeys = new Map();
  const dragData = new Map();
  const tabQueues = new Map();
  const activeByTab = new Map();
  const user = { paused: false, stopped: false }; // set only from the extension UI
  const clients = new Map(); // client -> { paused, stopped }
  const calls = new Set();
  const recorder = createRecorder();
  const leaving = new Map(); // tabs being navigated on purpose -> { discard, blocked, settle }
  const heldTabs = new Set(); // tabs where the user is picking an element
  const consoleErrors = new Map();
  let sequence = 0;
  const prepared = new Map(); // tabs running a batch -> cached prepare()
  let waiters = [];

  const inFlight = new Set();
  const command = (target, method, params = {}) => new Promise((resolve, reject) => {
    let finished = false;
    const entry = { tabId: target.tabId, cancel: () => finish(failure('CANCELLED', 'Execution cancelled; a command already sent may have taken effect.')) };
    const finish = (error, value) => {
      if (finished) return; finished = true; clearTimeout(timer); inFlight.delete(entry);
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(failure('TIMEOUT', `Browser command ${method} timed out.`)), 30000);
    inFlight.add(entry);
    Promise.resolve().then(() => api.debugger.sendCommand(target, method, params)).then((value) => finish(null, value), (error) => finish(error));
  });
  const sessionKey = (target) => `${target.tabId}:${target.sessionId || 'root'}`;
  const wake = () => { for (const resolve of waiters.splice(0)) resolve(); };
  const clientState = (id) => { if (!clients.has(id)) clients.set(id, { paused: false, stopped: false }); return clients.get(id); };
  function assertRunning(call) {
    if (call?.cancelled) throw failure('CANCELLED', 'Execution cancelled.');
    if (user.stopped) throw failure('USER_STOPPED', 'The user stopped execution in the extension. Only the user can resume it there.');
    if (clients.get(call?.clientId ?? null)?.stopped) throw failure('CANCELLED', 'Execution is stopped; call browser_control resume first.');
  }
  async function checkpoint(call = null) {
    assertRunning(call);
    const byUser = () => user.paused || heldTabs.has(call?.tabId);
    const started = Date.now();
    while (byUser() || clients.get(call?.clientId ?? null)?.paused) {
      const left = PAUSE_LIMIT_MS - (Date.now() - started);
      if (left <= 0) throw byUser() ? failure('USER_PAUSED', 'The user paused execution in the extension. Wait for the user before continuing.') : failure('PAUSED', 'Execution is paused; call browser_control resume.');
      let timer;
      await new Promise((resolve) => { waiters.push(resolve); timer = setTimeout(resolve, left); });
      clearTimeout(timer);
      assertRunning(call);
    }
  }
  async function releaseInputs(tabIds) {
    for (const tabId of tabIds) {
      if (dialogs.has(tabId)) continue;
      for (const key of heldKeys.get(tabId) || []) await command({ tabId }, 'Input.dispatchKeyEvent', { ...key, type: 'keyUp' }).catch(() => {});
      heldKeys.delete(tabId);
      await command({ tabId }, 'Input.dispatchMouseEvent', { type: 'mouseReleased', x: 0, y: 0, button: 'left', buttons: 0 }).catch(() => {});
      await command({ tabId }, 'Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }).catch(() => {});
    }
  }
  // clientId undefined means every client.
  const tabsTouchedBy = (clientId) => [...changedTabs].filter(([, owner]) => clientId === undefined || owner === clientId).map(([tabId]) => tabId);
  async function cleanup(clientId, { finish = true } = {}) {
    const tabIds = tabsTouchedBy(clientId);
    await releaseInputs(tabIds);
    const errors = [];
    for (const tabId of tabIds) {
      if (dialogs.has(tabId)) { errors.push({ tab_id: tabId, message: 'A JavaScript dialog is open.' }); continue; }
      const target = { tabId };
      for (const child of allTargets(tabId).filter((t) => t.sessionId)) {
        try { await command(child, 'Fetch.disable'); } catch (error) { errors.push({ tab_id: tabId, method: 'Fetch.disable (frame)', message: sanitize(error.message) }); }
      }
      for (const [method, params] of [
        ['Fetch.disable', {}], ['Input.setInterceptDrags', { enabled: false }], ['Input.cancelDragging', {}], ['Emulation.clearDeviceMetricsOverride', {}],
        ['Emulation.setTouchEmulationEnabled', { enabled: false }],
        ['Emulation.setFocusEmulationEnabled', { enabled: false }],
        ['Emulation.clearGeolocationOverride', {}], ['Emulation.setTimezoneOverride', { timezoneId: '' }],
        ['Emulation.setEmulatedMedia', { features: [] }],
        ['Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }],
      ]) {
        try { await command(target, method, params); }
        catch (error) { errors.push({ tab_id: tabId, method, message: sanitize(error.message) }); }
      }
      if (!tabLifecycle.finishSession) {
        await setActivityOverlay(api.debugger, tabId, { active: false, mode: 'done', glowEnabled: false, fadeAfterMs: 0 }).catch(() => {});
      }
    }
    if (finish) await tabLifecycle.finishSession?.(clientId).catch(() => {});
    for (const tabId of tabIds) { rules.delete(tabId); changedTabs.delete(tabId); }
    lastCleanup = { restored: errors.length === 0, errors };
    return lastCleanup;
  }
  async function cancelCalls(predicate) {
    const hit = [...calls].filter(predicate);
    for (const call of hit) call.cancelled = true;
    wake();
    const active = hit.filter((call) => call.active && call.tabId !== null);
    for (const { tabId } of active) {
      for (const entry of [...inFlight]) if (entry.tabId === tabId) entry.cancel();
      if (dialogs.has(tabId)) continue;
      await command({ tabId }, 'Runtime.terminateExecution').catch(() => {});
      await releaseInputs([tabId]);
    }
    // A cancelled call that is still queued settles once its predecessor does; do not wait for other clients.
    await Promise.allSettled(hit.filter((call) => call.active).map((call) => call.settled));
    return hit.length;
  }
  const cancelCall = async (clientId, callId) => ({ cancelled: await cancelCalls((call) => call.callId === callId && call.clientId === clientId) });
  const cancelAll = async () => { for (const { tab_id } of recorder.list()) recorder.discard(tab_id); await cancelCalls(() => true); await cleanup(undefined, { finish: false }); };
  const forgetClient = async (clientId) => { await cancelCalls((call) => call.clientId === clientId); clients.delete(clientId); recorder.forgetClient(clientId); };
  function holdTab(tabId, held) { if (held) heldTabs.add(tabId); else { heldTabs.delete(tabId); wake(); } }

  // Agents control only their own calls. The extension UI (byUser) controls everyone and cannot be overridden by an agent.
  async function control(action, { clientId = null, byUser = false } = {}) {
    if (!['pause', 'resume', 'stop'].includes(action)) throw failure('INVALID_ARGUMENT', 'Unknown execution control.');
    const state = byUser ? user : clientState(clientId);
    if (action === 'pause') state.paused = true;
    if (action === 'resume') {
      state.paused = false; state.stopped = false;
      if (byUser) for (const client of clients.values()) { client.paused = false; client.stopped = false; }
      wake();
      if (!byUser && user.stopped) throw failure('USER_STOPPED', 'The user stopped execution in the extension. Only the user can resume it there.');
      if (!byUser && user.paused) throw failure('USER_PAUSED', 'The user paused execution in the extension. Only the user can resume it there.');
    }
    if (action === 'stop') {
      state.paused = false; state.stopped = true;
      const scope = byUser ? undefined : clientId;
      for (const tabId of tabsTouchedBy(scope)) if (dialogs.has(tabId)) {
        await command({ tabId }, 'Page.handleJavaScriptDialog', { accept: false }).catch(() => {}); dialogs.delete(tabId);
      }
      await cancelCalls((call) => scope === undefined || call.clientId === scope);
      const restored = await cleanup(scope);
      return { ...status(clientId), cleanup: restored };
    }
    return status(clientId);
  }
  function status(clientId = null) {
    const own = clients.get(clientId) || {};
    const activeTasks = [...activeByTab.values()].map((call) => ({ id: call.id, method: call.method, tab_id: call.tabId, action: call.action }));
    return {
      paused: user.paused || Boolean(own.paused),
      stopped: user.stopped || Boolean(own.stopped),
      ...(user.paused || user.stopped ? { controlled_by_user: true } : {}),
      current: activeTasks[0] || null,
      active_tasks: activeTasks,
      queued_sequence: sequence,
      last_cleanup: lastCleanup,
      capabilities: [
        'frames', 'shadow_dom', 'coordinates', 'mouse', 'keyboard', 'touch', 'upload',
        'downloads', 'dialogs', 'evaluate', 'cdp', 'network_mock', 'emulation', 'batch',
        'tab_groups', 'per_tab_parallel', 'edge_glow', 'extract', 'storage', 'network_idle',
        'find', 'zoom', 'record', 'role_name_locator', 'auto_wait', 'observe', 'notes', 'user_messages',
      ],
    };
  }
  async function overlay(tabId, options) {
    if (!dialogs.has(tabId)) await setActivityOverlay(api.debugger, tabId, options);
  }
  // Background tabs draw about once per second or less, which stalls clicks and screenshots.
  // A tiny screencast keeps this tab drawing while a call runs, without resizing or focusing it.
  async function keepDrawing(tabId, active) {
    if (dialogs.has(tabId)) return;
    await command({ tabId }, active ? 'Page.startScreencast' : 'Page.stopScreencast', active ? { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16 } : {}).catch(() => {});
  }
  async function execute(call, params, handler) {
    const { tabId, method } = call;
    if (tabId !== null && dialogs.has(tabId) && !DIALOG_SAFE.has(method) && !(method === 'tab' && params.action === 'close')) {
      const dialog = dialogs.get(tabId);
      throw failure('DIALOG_OPEN', `A JavaScript ${dialog.type} is open: ${JSON.stringify(dialog.message)}. Answer it with browser_dialog first.`);
    }
    const overlayTabId = tabId !== null && method !== 'screenshot' && !(method === 'tab' && params.action === 'close') && !DIALOG_SAFE.has(method) ? tabId : null;
    let overlayInfo = null;
    if (overlayTabId) {
      try {
        overlayInfo = await getTabOverlay(overlayTabId);
        await overlay(overlayTabId, {
          active: true, mode: 'active',
          label: `${overlayInfo.groupTitle || 'AI'} · ${params.action || ACTION_LABELS[method] || method}`,
          colorHex: overlayInfo.colorHex, glowEnabled: overlayInfo.glowEnabled !== false,
        });
      } catch {}
    }
    const drawing = tabId !== null && DRAWING.has(method);
    // A dialog blocks the page, so a pending command would hang: report it and abandon the rest of the call.
    const interrupted = new Promise((resolve) => { call.onDialog = (dialog) => {
      if (method === 'dialog' || DIALOG_SAFE.has(method)) return;
      call.cancelled = true;
      const done = call.batchResults && [...call.batchResults];
      resolve(done
        ? { passed: done.length === params.steps.length - 1 && params.steps.at(-1).type === 'act', completed: done.length, interrupted_index: done.length, results: done, dialog }
        : { ...(call.action ? { action: call.action } : {}), dialog });
    }; });
    try {
      const work = (async () => { if (drawing) { await requireTab(tabId, params.allow_existing); await ensureDebugger(tabId); await keepDrawing(tabId, true); }
        const value = await handler(() => checkpoint(call)); await checkpoint(call); return value; })();
      work.catch(() => {});
      return await Promise.race([work, interrupted]);
    } finally {
      call.onDialog = null;
      if (drawing) await keepDrawing(tabId, false);
      if (overlayTabId && overlayInfo) {
        const latest = await getTabOverlay(overlayTabId).catch(() => overlayInfo) || overlayInfo;
        const hold = latest.holdSession;
        overlay(overlayTabId, {
          active: false, mode: hold ? 'standby' : 'done',
          label: `${latest.groupTitle || 'AI'} · ${hold ? 'em sessão' : 'concluído'}`,
          colorHex: latest.colorHex, glowEnabled: latest.glowEnabled !== false, fadeAfterMs: hold ? 0 : 1400,
        }).catch(() => {});
      }
      if (tabId !== null && !dialogs.has(tabId)) for (const target of allTargets(tabId)) await command(target, 'Runtime.releaseObjectGroup', { objectGroup: 'ai' }).catch(() => {});
    }
  }
  function queue(method, params, handler, meta = {}) {
    const tabId = Number.isInteger(params?.tab_id) ? params.tab_id : null;
    const call = { id: ++sequence, callId: meta.call_id || null, clientId: meta.client_id ?? null, method, action: params?.action ?? null, tabId, cancelled: false, active: false, newTabs: [], download: null };
    const queueKey = tabId ?? 'global';
    const previous = tabQueues.get(queueKey) || Promise.resolve();
    calls.add(call);
    const run = previous.then(async () => {
      await checkpoint(call);
      call.active = true; activeByTab.set(queueKey, call);
      try { return await execute(call, params, handler); }
      finally { activeByTab.delete(queueKey); }
    }).finally(() => { call.active = false; calls.delete(call); });
    const settled = run.catch(() => {});
    call.settled = settled;
    tabQueues.set(queueKey, settled);
    settled.finally(() => {
      if (tabQueues.get(queueKey) === settled) tabQueues.delete(queueKey);
    });
    return run;
  }
  const touch = (tabId) => changedTabs.set(tabId, activeByTab.get(tabId)?.clientId ?? changedTabs.get(tabId) ?? null);
  async function activate(tabId) {
    const tab = await api.tabs.update(tabId, { active: true });
    await api.windows.update(tab.windowId, { focused: true });
    touch(tabId);
  }
  async function prepare(p, focus = false) {
    const cached = prepared.get(p.tab_id);
    if (cached?.focus === focus) return cached.tab;
    const tab = await requireTab(p.tab_id, p.allow_existing);
    if (!tab.mcpOwned && p.allow_existing) await adopt(tab.id);
    touch(tab.id);
    if (focus) await activate(tab.id);
    await ensureDebugger(tab.id);
    await command({ tabId: tab.id }, 'Emulation.setFocusEmulationEnabled', { enabled: !focus });
    await command({ tabId: tab.id }, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
    if (prepared.has(p.tab_id)) prepared.set(p.tab_id, { tab, focus });
    return tab;
  }
  function invalidate(tabId, predicate = null) { references.drop(tabId, predicate); if (prepared.has(tabId)) prepared.set(tabId, null); }
  function allTargets(tabId) {
    return [{ tabId }, ...[...sessions.values()].filter((s) => s.target.tabId === tabId).map((s) => s.target)];
  }
  async function frames(tabId) {
    const result = [];
    for (const target of allTargets(tabId)) {
      try {
        const tree = await command(target, 'Page.getFrameTree');
        const visit = (node) => {
          const contextId = contexts.get(sessionKey(target))?.get(node.frame.id);
          result.push({ frame_id: node.frame.id, parent_id: node.frame.parentId || null, url: sanitize(node.frame.url), target, context_id: contextId });
          for (const child of node.childFrames || []) visit(child);
        };
        visit(tree.frameTree);
      } catch (error) { if (!target.sessionId) throw error; }
    }
    return [...new Map(result.map((f) => [f.frame_id, f])).values()];
  }
  async function frameContext(p) {
    if (!p.frame_id) return { target: { tabId: p.tab_id } };
    const frameId = references.frameId(p.tab_id, p.frame_id);
    const frame = (await frames(p.tab_id)).find((f) => f.frame_id === frameId);
    if (!frame) throw failure('STALE_TARGET', 'Frame no longer exists; take a fresh snapshot.');
    if (frame.context_id === undefined && frame.parent_id && !frame.target.sessionId) throw failure('STALE_TARGET', 'Frame execution context is not ready; take a fresh snapshot.');
    return { target: frame.target, contextId: frame.context_id };
  }
  async function evaluate(p) {
    const { target, contextId } = await frameContext(p);
    const response = await command(target, 'Runtime.evaluate', {
      expression: p.expression, contextId, awaitPromise: true, returnByValue: p.return_by_value !== false,
      timeout: Math.min(p.timeout_ms || 10000, 30000), objectGroup: 'ai',
    });
    if (response.exceptionDetails) throw failure('JAVASCRIPT_ERROR', response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result;
  }
  async function call(ref, fn, args = []) {
    let resolved;
    try { resolved = await command(ref.target, 'DOM.resolveNode', { backendNodeId: ref.backendNodeId, executionContextId: ref.contextId, objectGroup: 'ai' }); }
    catch (error) { if (error.code === 'CANCELLED' || error.code === 'TIMEOUT') throw error; throw failure('STALE_TARGET', 'Element no longer exists; take a fresh snapshot.'); }
    if (!resolved.object?.objectId) throw failure('STALE_TARGET', 'Element no longer exists; take a fresh snapshot.');
    const response = await command(ref.target, 'Runtime.callFunctionOn', {
      objectId: resolved.object.objectId, functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true,
    });
    if (response.exceptionDetails) {
      const message = String(response.exceptionDetails.exception?.description || response.exceptionDetails.text).split('\n    at ')[0].replace(/^Error: /, '');
      const code = /obstructed/i.test(message) ? 'ELEMENT_OBSTRUCTED' : /not visible/i.test(message) ? 'ELEMENT_NOT_VISIBLE'
        : /is disabled/i.test(message) ? 'ELEMENT_DISABLED' : /no longer attached/i.test(message) ? 'STALE_TARGET' : 'ELEMENT_ERROR';
      throw failure(code, sanitize(message));
    }
    return response.result?.value;
  }
  async function resolve(p) {
    if (p.uid) {
      const ref = references.get(p.tab_id, p.uid);
      if (!ref) throw failure('STALE_TARGET', 'Unknown or stale uid; take a fresh browser_snapshot.');
      return ref;
    }
    if (!p.selector && (p.role || p.name)) {
      const { nodes } = await snapshots.collect(p);
      return references.get(p.tab_id, pickNode(nodes, p).uid);
    }
    if (!p.selector) return null;
    const { target, contextId } = await frameContext(p);
    const result = await evaluate({ ...p, return_by_value: false, expression: `(${function (selector) {
      function find(root) {
        const own = root.querySelector(selector); if (own) return own;
        for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) { const found = find(el.shadowRoot); if (found) return found; } }
        return null;
      }
      return find(document);
    }.toString()})(${JSON.stringify(p.selector)})` });
    if (!result.objectId || result.subtype === 'null') throw failure('ELEMENT_NOT_FOUND', 'Selector did not match an element.');
    const { node } = await command(target, 'DOM.describeNode', { objectId: result.objectId });
    return { target, contextId, backendNodeId: node.backendNodeId, frame_id: p.frame_id ? references.frameId(p.tab_id, p.frame_id) : undefined };
  }
  async function frameOffset(tabId, frameId) {
    if (!frameId) return { x: 0, y: 0 };
    const list = await frames(tabId);
    const frame = list.find((f) => f.frame_id === frameId);
    if (!frame?.parent_id) return { x: 0, y: 0 };
    const parent = list.find((f) => f.frame_id === frame.parent_id);
    if (!parent) throw failure('STALE_TARGET', 'Parent frame disappeared.');
    const { backendNodeId } = await command(parent.target, 'DOM.getFrameOwner', { frameId });
    await command(parent.target, 'DOM.scrollIntoViewIfNeeded', { backendNodeId });
    const own = await call({ target: parent.target, backendNodeId, contextId: parent.context_id }, function () {
      const r = this.getBoundingClientRect(); return { x: r.left + this.clientLeft, y: r.top + this.clientTop };
    });
    const offset = await frameOffset(tabId, parent.frame_id);
    return { x: own.x + offset.x, y: own.y + offset.y };
  }
  async function point(p, ref, { allowMoving = false } = {}) {
    if (!ref) {
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) throw failure('INVALID_ARGUMENT', 'Provide uid, selector, or x and y.');
      const { cssVisualViewport: viewport } = await command({ tabId: p.tab_id }, 'Page.getLayoutMetrics');
      if (p.x >= viewport.clientWidth || p.y >= viewport.clientHeight) throw failure('OUTSIDE_VIEWPORT', 'Coordinates are outside the viewport.');
      return { x: p.x, y: p.y };
    }
    await command(ref.target, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.backendNodeId });
    const rect = () => call(ref, function () { const r = this.getBoundingClientRect(); return { x: r.x, y: r.y }; });
    const before = await rect();
    await sleep(60);
    const position = await call(ref, function () {
      if (!this.isConnected) throw new Error('Element is no longer attached; take a fresh snapshot.');
      const rect = this.getBoundingClientRect();
      const x = Math.max(0, rect.left) + (Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) / 2;
      const y = Math.max(0, rect.top) + (Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)) / 2;
      if (!rect.width || !rect.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || getComputedStyle(this).visibility === 'hidden') throw new Error('Element is not visible.');
      if (this.disabled) throw new Error('Element is disabled.');
      let hit = document.elementFromPoint(x, y);
      while (hit?.shadowRoot?.elementFromPoint(x, y) && hit.shadowRoot.elementFromPoint(x, y) !== hit) hit = hit.shadowRoot.elementFromPoint(x, y);
      const ownLabel = [...(this.labels || [])].some((label) => label.contains(hit));
      if (hit !== this && !this.contains(hit) && !ownLabel && !this.getRootNode().host?.contains(hit)) {
        const text = (hit?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 60);
        const classes = typeof hit?.className === 'string' && hit.className.trim() ? '.' + hit.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
        throw new Error(`Element is obstructed by <${hit ? hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + classes : 'unknown'}>${text ? ` "${text}"` : ''}.`);
      }
      return { x, y, left: rect.x, top: rect.y };
    });
    if (!allowMoving && (Math.abs(position.left - before.x) > 1 || Math.abs(position.top - before.y) > 1)) throw failure('ELEMENT_MOVING', 'Element is still moving.');
    const offset = await frameOffset(p.tab_id, ref.frame_id);
    return { x: position.x + offset.x, y: position.y + offset.y };
  }
  const snapshots = createSnapshots({ command, frames, call, references, sanitize });
  // Leaves a page. Unsaved work is kept unless the caller said to discard it.
  async function leave(p, go) {
    const state = { discard: p.discard_changes === true, blocked: false };
    const settled = new Promise((resolve) => { state.settle = resolve; });
    leaving.set(p.tab_id, state);
    try {
      const navigation = Promise.resolve(go()); navigation.catch(() => {});
      await Promise.race([settled, navigation.then(() => sleep(600))]);
    } finally { leaving.delete(p.tab_id); }
    if (state.blocked) throw failure('UNSAVED_CHANGES', 'The page has unsaved changes, so it was not left. Save them, or repeat with discard_changes:true if they can be lost.');
    invalidate(p.tab_id);
  }
  // Recording never makes an action fail: a frame that cannot be captured is skipped.
  async function recordFrame(tabId, caption, options) {
    const item = recorder.active(tabId);
    if (!item || dialogs.has(tabId)) return;
    try {
      const { data } = await screenshot({ tab_id: tabId, hide_pointer: false, hide_overlay: false, hide_glow: true, max_width: Math.max(item.maxWidth, 100) });
      recorder.add(tabId, data, caption, options);
    } catch {}
  }
  // Name of the target for a caption. Editable content is never used, so typed text cannot leak.
  async function captionFor(p, ref) {
    let target = p.name || ref?.label;
    if (!target && ref) target = await call(ref, function () {
      const editable = this.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(this.tagName);
      const text = this.getAttribute?.('aria-label') || this.labels?.[0]?.innerText || this.title || this.placeholder || (editable ? this.name || this.id : this.innerText);
      return (text || '').trim().replace(/\s+/g, ' ').slice(0, 60);
    }).catch(() => '');
    return describeAction({ method: 'act', action: p.action, target: target ? sanitize(target).slice(0, 60) : '' });
  }
  async function record(p, clientId) {
    if (p.action === 'start') {
      await prepare(p); recorder.start(p.tab_id, clientId, { maxWidth: p.max_width });
      await recordFrame(p.tab_id, 'Início');
      if (!recorder.active(p.tab_id)?.frames.length) { recorder.discard(p.tab_id); throw failure('RECORDING_FAILED', 'The page could not be captured.'); }
      return { recording: true, tab_id: p.tab_id };
    }
    const item = recorder.active(p.tab_id);
    if (!item || item.clientId !== clientId) throw failure('NOT_RECORDING', 'You are not recording this tab. Recordings are discarded when the tab closes or the connection drops.');
    if (p.action === 'cancel') { recorder.discard(p.tab_id); return { recording: false, discarded: true }; }
    await recordFrame(p.tab_id, null);
    const { bytes, ...info } = await recorder.stop(p.tab_id);
    let binary = ''; for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return { recording: false, ...info, data: btoa(binary) };
  }
  async function snapshot(p) {
    await prepare(p);
    return snapshots.snapshot(p, p.selector || p.uid ? await resolve(p) : null);
  }
  // Retry only while nothing has been sent to the page: locating is safe to repeat, acting is not.
  async function locate(p, check, { needPoint = true } = {}) {
    const deadline = Date.now() + (p.timeout_ms ?? 3000);
    for (;;) {
      await check();
      const expired = Date.now() >= deadline;
      try {
        const ref = await resolve(p);
        return { ref, position: needPoint ? await point(p, ref, { allowMoving: expired }) : null };
      } catch (error) { if (expired || !RETRYABLE.has(error.code)) throw error; }
      await sleep(p.role || p.name ? 200 : 100);
    }
  }
  const isSensitiveField = function () {
    const text = [this.type, this.name, this.id, this.autocomplete, this.placeholder, this.getAttribute?.('aria-label'), this.labels?.[0]?.innerText].join(' ');
    return Boolean(this.hasAttribute?.('data-ai-sensitive')) || /passw|senha|secret|token|credential|api.?key|one-time-code|cc-(number|csc)|cvv|\botp\b/i.test(text);
  };
  // A compact account of what a call did, so a model rarely needs another snapshot.
  const readMessages = async (tabId) => (await evaluate({ tab_id: tabId, expression: `(${function () {
    const selector = '[role=alert],[role=status],[role=alertdialog],[role=dialog],[aria-live=assertive],dialog[open],.toast,.modal.show,.modal.in,.swal2-popup';
    const all = [...document.querySelectorAll(selector)].filter((el) => {
      const r = el.getBoundingClientRect(); const style = getComputedStyle(el);
      return r.width && r.height && style.visibility !== 'hidden' && !el.closest('[aria-hidden=true]');
    });
    return [...new Set(all.filter((el) => !all.some((other) => other !== el && other.contains(el)))
      .map((el) => (el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 200)).filter(Boolean))].slice(0, 5);
  }.toString()})()` }).catch(() => null))?.value || [];
  async function observeStart(p) {
    const tab = await api.tabs.get(p.tab_id);
    const mark = { at: Date.now(), url: tab.url, title: tab.title, messages: await readMessages(p.tab_id), errors: consoleErrors.get(p.tab_id)?.total || 0, inflight: new Set(inflightRequests.get(p.tab_id) || []) };
    if (p.observe === 'changes') mark.nodes = await snapshots.collect({ tab_id: p.tab_id });
    return mark;
  }
  async function observeEnd(p, mark, check) {
    const settleBy = Date.now() + 1000;
    let tab;
    do {
      await sleep(80); await check();
      tab = await api.tabs.get(p.tab_id);
      const started = [...(inflightRequests.get(p.tab_id) || [])].some((id) => !mark.inflight.has(id));
      if (tab.status !== 'loading' && !started && Date.now() - (lastNetworkActivity.get(p.tab_id) || 0) > 120 && Date.now() - mark.at > 150) break;
    } while (Date.now() < settleBy);
    const page = {};
    if (tab.url !== mark.url) page.url = sanitize(tab.url);
    if ((tab.title || '') !== (mark.title || '')) page.title = sanitize(tab.title || '');
    if (tab.status === 'loading') page.loading = true;
    else {
      const fresh = (await readMessages(p.tab_id)).filter((text) => !mark.messages.includes(text)).map(sanitize);
      if (fresh.length) page.messages = fresh;
    }
    const errors = consoleErrors.get(p.tab_id);
    if (errors && errors.total > mark.errors) page.console_errors = errors.recent.slice(-Math.min(3, errors.total - mark.errors));
    const call = activeByTab.get(p.tab_id);
    if (call?.newTabs.length) page.new_tabs = call.newTabs;
    if (call?.download) page.download = call.download;
    if (mark.nodes) page.changes = snapshots.diff(mark.nodes, await snapshots.collect({ tab_id: p.tab_id }));
    return Object.keys(page).length ? page : null;
  }
  async function actAndObserve(p, check) {
    if (p.observe === 'none' || ['move', 'hover'].includes(p.action) && p.observe !== 'changes') return act(p, check);
    await prepare(p, await followActions());
    const mark = await observeStart(p);
    const result = await act(p, check);
    const page = await observeEnd(p, mark, check);
    return page ? { ...result, page } : result;
  }
  async function act(p, check) {
    const following = await followActions();
    const overlayMeta = await getTabOverlay(p.tab_id).catch(() => ({ colorHex: '#ff6a00' }));
    const pointerColor = overlayMeta?.colorHex || '#ff6a00';
    const pointerOptions = { check, steps: following ? 8 : 1, colorHex: pointerColor };
    const move = (dbgApi, tabId, x, y, options = {}) => movePointer(dbgApi, tabId, x, y, {
      ...pointerOptions,
      ...options,
      steps: following ? (options.steps || 8) : (options.buttons ? 6 : 1),
    });
    const allowedActions = [
      'move', 'hover', 'click', 'right_click', 'double_click', 'triple_click', 'fill', 'type_text',
      'press_key', 'scroll', 'scroll_into_view', 'clear', 'focus', 'navigate',
      'drag', 'select', 'check', 'uncheck', 'upload', 'tap', 'swipe', 'pinch',
    ];
    if (!allowedActions.includes(p.action)) throw failure('INVALID_ARGUMENT', 'Unsupported action.');
    await prepare(p, following);
    const target = { tabId: p.tab_id };
    const action = p.action;
    if (action === 'navigate') { const url = webUrl(p.url); await leave(p, () => api.tabs.update(p.tab_id, { url })); return { action }; }
    if (action === 'type_text') {
      // Unknown focus (for example inside another frame) counts as sensitive.
      const focus = await evaluate({ tab_id: p.tab_id, expression: `(()=>{let e=document.activeElement;while(e?.shadowRoot?.activeElement)e=e.shadowRoot.activeElement;return !e||e===document.body||e.tagName==='IFRAME'?true:(${isSensitiveField.toString()}).call(e)})()` }).catch(() => null);
      await command(target, 'Input.insertText', { text: p.text || '' });
      return { action, sensitive: Boolean(p.sensitive) || focus?.value !== false };
    }
    if (action === 'press_key') {
      const codes = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, ' ': 32, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
      const modifiers = (p.modifiers || []).reduce((n, m) => n | ({ Alt: 1, Control: 2, Meta: 4, Shift: 8 }[m] || 0), 0);
      const key = p.key === 'Space' ? ' ' : p.key;
      if (!key) throw failure('INVALID_ARGUMENT', 'A key is required.');
      const event = { key, code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key.length === 1 && /\d/.test(key) ? `Digit${key}` : key === ' ' ? 'Space' : key,
        windowsVirtualKeyCode: codes[key] || (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0), modifiers };
      for (let press = 0; press < (p.repeat || 1); press++) {
      if (press) await check();
      heldKeys.set(p.tab_id, [event]);
      try {
        await command(target, 'Input.dispatchKeyEvent', { ...event, type: 'keyDown', ...(key.length === 1 && !modifiers ? { text: key, unmodifiedText: key } : {}) });
        await check();
      } finally { await command(target, 'Input.dispatchKeyEvent', { ...event, type: 'keyUp' }); heldKeys.delete(p.tab_id); }
      }
      return { action };
    }
    if (action === 'upload') {
      const { ref } = await locate(p, check, { needPoint: false }); if (!ref) throw failure('INVALID_ARGUMENT', 'Upload requires an element.');
      await command(ref.target, 'DOM.setFileInputFiles', { backendNodeId: ref.backendNodeId, files: p.files });
      return { action, files_count: p.files.length };
    }
    if (action === 'scroll_into_view') {
      const { ref } = await locate(p, check, { needPoint: false }); if (!ref) throw failure('INVALID_ARGUMENT', 'scroll_into_view requires uid or selector.');
      await command(ref.target, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: ref.backendNodeId });
      return { action };
    }
    if (action === 'focus') {
      const { ref } = await locate(p, check, { needPoint: false }); if (!ref) throw failure('INVALID_ARGUMENT', 'focus requires uid or selector.');
      await call(ref, function () { this.focus(); return true; });
      return { action };
    }
    if (action === 'clear') {
      const { ref } = await locate(p, check, { needPoint: false }); if (!ref) throw failure('INVALID_ARGUMENT', 'clear requires uid or selector.');
      await call(ref, function () {
        if ('value' in this) {
          this.focus();
          this.value = '';
          this.dispatchEvent(new Event('input', { bubbles: true }));
          this.dispatchEvent(new Event('change', { bubbles: true }));
        } else if (this.isContentEditable) {
          this.focus();
          this.textContent = '';
          this.dispatchEvent(new Event('input', { bubbles: true }));
        } else throw new Error('Target is not editable.');
      });
      return { action };
    }

    if (action === 'select') return select(p, check, pointerOptions);
    const anywhere = action === 'scroll' && !p.uid && !p.selector && !p.role && !p.name && p.x === undefined;
    let { ref, position } = anywhere ? { ref: null, position: { x: 300, y: 300 } } : await locate(p, check);
    if (recorder.active(p.tab_id) && !anywhere) {
      const activeCall = activeByTab.get(p.tab_id);
      const caption = await captionFor(p, ref);
      if (activeCall) activeCall.caption = caption;
      await showPointer(api.debugger, p.tab_id, position.x, position.y, false, pointerColor);
      await sleep(150); // let the cursor finish its transition
      await recordFrame(p.tab_id, caption, { before: true });
      ({ ref, position } = await locate(p, check)); // the page may have moved while the frame was taken
    }
    if (action === 'move' || action === 'hover') { await move(api.debugger, p.tab_id, position.x, position.y, { check }); return { action }; }
    if (action === 'scroll') {
      await move(api.debugger, p.tab_id, position.x, position.y, { check });
      await command(target, 'Input.dispatchMouseEvent', { type: 'mouseWheel', ...position, deltaX: p.delta_x || 0, deltaY: p.delta_y || 0 });
      return { action };
    }
    if (action === 'drag') {
      const destination = p.to_uid || p.to_selector ? (await locate({ ...p, role: undefined, name: undefined, uid: p.to_uid, selector: p.to_selector }, check)).position : { x: p.to_x, y: p.to_y };
      if (!Number.isFinite(destination.x) || !Number.isFinite(destination.y)) throw failure('INVALID_ARGUMENT', 'Drag requires a destination.');
      dragData.delete(p.tab_id);
      await command(target, 'Input.setInterceptDrags', { enabled: true });
      await move(api.debugger, p.tab_id, position.x, position.y, { check });
      await command(target, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', buttons: 1, clickCount: 1 });
      try {
        await move(api.debugger, p.tab_id, destination.x, destination.y, { check, buttons: 1, steps: 20 });
        const data = dragData.get(p.tab_id);
        if (data) {
          await command(target, 'Input.dispatchDragEvent', { type: 'dragEnter', ...destination, data });
          await command(target, 'Input.dispatchDragEvent', { type: 'dragOver', ...destination, data });
          await check();
          await command(target, 'Input.dispatchDragEvent', { type: 'drop', ...destination, data });
        }
      } finally {
        await command(target, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...destination, button: 'left', buttons: 0, clickCount: 1 });
        await command(target, 'Input.setInterceptDrags', { enabled: false });
        dragData.delete(p.tab_id);
      }
      return { action };
    }
    if (action === 'tap' || action === 'swipe' || action === 'pinch') {
      await move(api.debugger, p.tab_id, position.x, position.y, { check });
      if (action === 'pinch') await command(target, 'Input.synthesizePinchGesture', { ...position, scaleFactor: p.scale || 1.5, gestureSourceType: 'touch' });
      else {
        await command(target, 'Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...position, id: 1 }] });
        try {
          if (action === 'swipe') for (let i = 1; i <= 12; i++) {
            await check();
            const at = { x: position.x + ((p.to_x ?? position.x) - position.x) * i / 12, y: position.y + ((p.to_y ?? position.y) - position.y) * i / 12 };
            await move(api.debugger, p.tab_id, at.x, at.y, { check, steps: 1 });
            await command(target, 'Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...at, id: 1 }] });
          }
        } finally { await command(target, 'Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
      }
      return { action };
    }
    if (action === 'check' || action === 'uncheck') {
      if (!ref) throw failure('INVALID_ARGUMENT', 'Checkbox requires an element.');
      if (await call(ref, function () { return this.checked; }) === (action === 'check')) return { action, unchanged: true };
    }
    await clickAt(api.debugger, p.tab_id, position.x, position.y, 80, { ...pointerOptions, button: action === 'right_click' ? 'right' : 'left', clickCount: { double_click: 2, triple_click: 3 }[action] || 1 });
    if (action === 'fill') {
      if (!ref) throw failure('INVALID_ARGUMENT', 'Fill requires an element.');
      const sensitive = Boolean(p.sensitive) || await call(ref, isSensitiveField);
      await call(ref, function (sensitive) {
        if (!(this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) && !this.isContentEditable) throw new Error('Target is not editable.');
        if (sensitive) this.setAttribute('data-ai-sensitive', 'true');
        this.focus(); this.select?.();
      }, [sensitive]);
      await command(target, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
      await command(target, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
      await command(target, 'Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      await command(target, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      await command(target, 'Input.insertText', { text: p.text || '' });
      const value = sensitive ? undefined : await call(ref, function () { return 'value' in this ? this.value : this.textContent; }).catch(() => undefined);
      return { action, sensitive, ...(typeof value === 'string' ? { value: value.length > 200 ? `${value.slice(0, 200)}…` : value } : {}) };
    }
    return { action };
  }
  async function select(p, check, pointerOptions) {
    const wanted = p.values || [p.text];
    const { ref } = await locate(p, check, { needPoint: false });
    if (!ref) throw failure('INVALID_ARGUMENT', 'Select requires an element.');
    if (await call(ref, function () { return this instanceof HTMLSelectElement; })) {
      const chosen = await call(ref, function (wanted) {
        const normalized = wanted.map((w) => String(w ?? '').trim());
        const lower = normalized.map((w) => w.toLowerCase());
        const hits = [...this.options].filter((option) => {
          const text = (option.textContent || '').trim();
          return normalized.includes(option.value) || lower.includes(text.toLowerCase());
        });
        if (!hits.length) throw new Error(`No option matched: ${normalized.join(', ')}. Options: ${[...this.options].slice(0, 15).map((option) => option.textContent.trim()).join(' | ')}`);
        for (const option of this.options) option.selected = hits.includes(option);
        this.dispatchEvent(new Event('input', { bubbles: true }));
        this.dispatchEvent(new Event('change', { bubbles: true }));
        return hits.map((option) => option.textContent.trim());
      }, [wanted]);
      return { action: 'select', selected: chosen.map(sanitize) };
    }
    if (wanted.length !== 1) throw failure('INVALID_ARGUMENT', 'Custom lists accept one option per select action.');
    // Custom combobox (ARIA listbox, select2 and similar): open it and click the matching option like a user.
    const click = async (at) => clickAt(api.debugger, p.tab_id, at.x, at.y, 80, pointerOptions);
    const findOption = async () => {
      const { nodes } = await snapshots.collect({ tab_id: p.tab_id, frame_id: p.frame_id });
      return pickNode(nodes.filter((node) => ['option', 'treeitem', 'menuitem', 'menuitemradio'].includes(node.role)), { name: wanted[0], nth: p.nth });
    };
    const { position } = await locate(p, check);
    if (await call(ref, function () { return this.getAttribute('aria-expanded') !== 'true'; })) await click(position);
    const deadline = Date.now() + (p.timeout_ms ?? 3000);
    let typed = false;
    for (;;) {
      await check();
      let option;
      try { option = await findOption(); }
      catch (error) {
        if (error.code !== 'ELEMENT_NOT_FOUND' || Date.now() >= deadline) throw error;
        // Searchable lists load or reveal options only after typing.
        if (!typed && Date.now() > deadline - (p.timeout_ms ?? 3000) * 0.7) {
          typed = true;
          const searchable = await evaluate({ tab_id: p.tab_id, frame_id: p.frame_id, expression: "(()=>{const e=document.activeElement;return Boolean(e&&e.tagName==='INPUT'&&!e.readOnly&&!e.value)})()" }).catch(() => null);
          if (searchable?.value) await command({ tabId: p.tab_id }, 'Input.insertText', { text: String(wanted[0]) });
        }
        await sleep(150); continue;
      }
      const found = await locate({ tab_id: p.tab_id, uid: option.uid, timeout_ms: 1500 }, check);
      await click(found.position);
      return { action: 'select', selected: [option.name] };
    }
  }
  async function condition(p) {
    if (p.condition === 'url') return { passed: (await api.tabs.get(p.tab_id)).url.includes(p.text ?? p.expected ?? '') };
    if (p.condition === 'network') {
      const entries = (await diagnostics('network', p)).requests;
      return { passed: entries.some((e) => (!p.text || e.url.includes(p.text)) && (p.status === undefined || e.status === p.status)) };
    }
    if (p.condition === 'network_idle') {
      const inflight = inflightRequests.get(p.tab_id)?.size || 0;
      const lastAt = lastNetworkActivity.get(p.tab_id) || 0;
      const idleMs = Math.max(100, Math.min(10000, Number(p.idle_ms) || 500));
      return { passed: inflight === 0 && (Date.now() - lastAt >= idleMs), inflight };
    }
    if (p.condition === 'console_clean') {
      const entries = (await diagnostics('console', { ...p, level: 'error', limit: 20 })).entries;
      return { passed: entries.length === 0, error_count: entries.length, errors: entries.slice(0, 5) };
    }
    if (p.condition === 'javascript') { const result = await evaluate(p); return { passed: Boolean(result.value), actual: result.value }; }
    if (p.condition === 'text' || !p.condition) {
      const result = await evaluate({ ...p, expression: 'document.body?.innerText || ""' });
      return { passed: String(result.value || '').includes(p.text ?? p.expected ?? '') };
    }
    if (p.condition === 'count') {
      const result = await evaluate({ ...p, expression: `document.querySelectorAll(${JSON.stringify(p.selector)}).length` });
      return { passed: result.value === p.expected, actual: result.value };
    }
    if (p.condition === 'user_message') return { passed: messages.has(p.client_id) };
    let ref;
    try { ref = await resolve(p); }
    catch (error) { if (error.code === 'ELEMENT_NOT_FOUND' && p.condition === 'hidden') return { passed: true }; throw error; }
    if (!ref) throw failure('INVALID_ARGUMENT', 'Element condition requires uid or selector.');
    const actual = await call(ref, function (kind) {
      if (kind === 'checked') return Boolean(this.checked);
      if (kind === 'value') return this.value;
      const r = this.getBoundingClientRect(); return Boolean(r.width && r.height && getComputedStyle(this).visibility !== 'hidden' && getComputedStyle(this).display !== 'none');
    }, [p.condition]);
    return { passed: p.condition === 'hidden' ? !actual : p.condition === 'value' || p.condition === 'checked' ? actual === p.expected : Boolean(actual), actual };
  }
  async function wait(p, check) {
    await prepare(p);
    const start = Date.now();
    let last;
    while (Date.now() - start < (p.timeout_ms || 5000)) {
      await check();
      try { last = await condition(p); if (last.passed) return { ...last, found: true }; }
      catch (error) { if (!['ELEMENT_NOT_FOUND', 'STALE_TARGET'].includes(error.code)) throw error; }
      await sleep(p.role || p.name || p.condition === 'user_message' ? 250 : 100);
    }
    if (p.condition === 'user_message') return { found: false, hint: 'No message yet; wait again if you still need the user.' };
    throw failure('TIMEOUT', `Condition ${p.condition || 'text'} did not become true within ${p.timeout_ms || 5000}ms.`);
  }
  async function screenshot(p) {
    await prepare(p);
    const list = await frames(p.tab_id);
    const maskId = `ai-mask-${Date.now()}`;
    const hidden = [p.hide_pointer !== false && '[data-glint-pointer]', (p.hide_overlay !== false || p.hide_glow) && '[data-glint-glow]', p.hide_overlay !== false && '[data-glint-notes]'].filter(Boolean).join(',');
    try {
      for (const frame of list) await evaluate({ tab_id: p.tab_id, frame_id: frame.frame_id, expression: `(${function (id, css) {
        const root = document.createElement('div'); root.id = id; root.setAttribute('aria-hidden', 'true');
        const collect = (node) => {
          for (const el of node.querySelectorAll('input[type=password],input[name*=token i],input[name*=secret i],[data-ai-sensitive]')) {
            const r = el.getBoundingClientRect(); const cover = document.createElement('div');
            Object.assign(cover.style, { position: 'absolute', left: (r.left + scrollX) + 'px', top: (r.top + scrollY) + 'px', width: r.width + 'px', height: r.height + 'px', background: '#333', zIndex: '2147483647', pointerEvents: 'none' }); root.appendChild(cover);
          }
          for (const el of node.querySelectorAll('*')) if (el.shadowRoot) collect(el.shadowRoot);
        }; collect(document);
        if (css) { const style = document.createElement('style'); style.textContent = css; root.appendChild(style); }
        document.documentElement.appendChild(root);
      }.toString()})(${JSON.stringify(maskId)},${JSON.stringify(hidden ? `${hidden}{visibility:hidden!important}` : '')})` });
      const format = p.format === 'jpeg' ? 'jpeg' : 'png';
      const options = { format, ...(format === 'jpeg' ? { quality: 80 } : {}), captureBeyondViewport: Boolean(p.full_page), fromSurface: true };
      const element = p.uid || p.selector || p.role || p.name ? await resolve(p) : null;
      let box = null;
      if (element) {
        await command(element.target, 'DOM.scrollIntoViewIfNeeded', { backendNodeId: element.backendNodeId });
        const rect = await call(element, function () { const r = this.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; });
        if (!rect.width || !rect.height) throw failure('ELEMENT_NOT_VISIBLE', 'Element is not visible.');
        const offset = await frameOffset(p.tab_id, element.frame_id);
        box = { ...rect, x: rect.x + offset.x, y: rect.y + offset.y };
      }
      const metrics = await command({ tabId: p.tab_id }, 'Page.getLayoutMetrics');
      const view = metrics.cssVisualViewport;
      const resized = Boolean(p.max_width || p.zoom);
      // Areas are relative to the viewport, like click coordinates; the protocol wants page coordinates.
      if (!box && p.clip) box = p.full_page ? { ...p.clip, x: p.clip.x - view.pageX, y: p.clip.y - view.pageY } : { ...p.clip };
      if (!box && !p.full_page && resized) box = { x: 0, y: 0, width: view.clientWidth, height: view.clientHeight };
      if (box) options.clip = { x: box.x + view.pageX, y: box.y + view.pageY, width: box.width, height: box.height, scale: 1 };
      else if (p.full_page) options.clip = { x: 0, y: 0, width: metrics.cssContentSize.width, height: metrics.cssContentSize.height, scale: 1 };
      // Reaching outside the viewport makes the browser resize the page, so do it only when needed.
      if (box && (box.x < 0 || box.y < 0 || box.x + box.width > view.clientWidth || box.y + box.height > view.clientHeight)) options.captureBeyondViewport = true;
      let area;
      if (options.clip) {
        const ratio = Number((await evaluate({ tab_id: p.tab_id, expression: 'devicePixelRatio' })).value) || 1;
        if (p.zoom) options.clip.scale = p.zoom;
        if (p.max_width) options.clip.scale = Math.min(options.clip.scale, p.max_width / (options.clip.width * ratio));
        const pixels = options.clip.width * options.clip.height * (options.clip.scale * ratio) ** 2;
        if (p.zoom && pixels > 16_000_000) throw failure('INVALID_ARGUMENT', 'That zoom makes the image too large; choose a smaller area.');
        if (element || p.clip || resized) area = { x: Math.round(options.clip.x - view.pageX), y: Math.round(options.clip.y - view.pageY), width: Math.round(options.clip.width), height: Math.round(options.clip.height), scale: Math.round(options.clip.scale * ratio * 1000) / 1000 };
      }
      const image = await command({ tabId: p.tab_id }, 'Page.captureScreenshot', options);
      return { tab_id: p.tab_id, url: sanitize((await api.tabs.get(p.tab_id)).url), data: image.data, mime_type: `image/${format}`, ...(area ? { area } : {}) };
    } finally {
      for (const frame of list) await evaluate({ tab_id: p.tab_id, frame_id: frame.frame_id, expression: `document.getElementById(${JSON.stringify(maskId)})?.remove()` }).catch(() => {});
    }
  }
  async function extract(p) {
    await prepare(p);
    const mode = p.mode || 'text';
    const maxItems = Math.max(1, Math.min(500, Number(p.max_items) || 200));
    const response = await evaluate({
      tab_id: p.tab_id,
      frame_id: p.frame_id,
      expression: `(${function (selector, mode, maxItems, offset, maxChars) {
        function find(root, sel) {
          const own = root.querySelector(sel); if (own) return own;
          for (const el of root.querySelectorAll('*')) if (el.shadowRoot) { const f = find(el.shadowRoot, sel); if (f) return f; }
          return null;
        }
        const rootEl = selector ? find(document, selector) : document.body;
        if (!rootEl) return { found: false };
        const part = (text, extra = {}) => ({ found: true, ...extra, text: text.slice(offset, offset + maxChars), ...(offset || text.length > maxChars ? { offset, total_length: text.length, truncated: text.length > offset + maxChars } : {}) });
        if (mode === 'text') return part(rootEl.innerText || rootEl.textContent || '');
        if (mode === 'article') {
          const skip = 'nav,footer,aside,script,style,noscript,template,button,select,input,textarea,[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[aria-hidden=true],[hidden]';
          const size = (el) => [...el.querySelectorAll('p,li,h1,h2,h3,td')].filter((item) => !item.closest(skip)).reduce((sum, item) => sum + item.textContent.trim().length, 0);
          let main = rootEl;
          if (!selector) {
            const marked = [...document.querySelectorAll('article,main,[role=main]')].map((el) => [el, size(el)]).sort((a, b) => b[1] - a[1])[0];
            if (marked?.[1] > 200) main = marked[0];
            // Without markup, go down while one child holds most of the text.
            else for (;;) { const total = size(main); const child = [...main.children].find((el) => size(el) > total * 0.7); if (!child || total < 200) break; main = child; }
          }
          let text = '';
          const visit = (node) => {
            if (node.nodeType === 3) { text += node.nodeValue.replace(/\s+/g, ' '); return; }
            if (node.nodeType !== 1 || node.matches(skip) || (node.tagName === 'HEADER' && !main.closest('article') && !node.closest('article'))) return;
            const style = getComputedStyle(node);
            if (style.display === 'none' || style.visibility === 'hidden') return;
            if (node.tagName === 'BR') { text += '\n'; return; }
            const block = !/^(inline|contents)/.test(style.display) && !/^table-cell/.test(style.display);
            const level = /^H([1-6])$/.exec(node.tagName)?.[1];
            if (block) text += '\n';
            if (level) text += '\n' + '#'.repeat(Number(level)) + ' ';
            if (node.tagName === 'LI') text += '- ';
            for (const child of node.shadowRoot?.childNodes || node.childNodes) visit(child);
            if (style.display === 'table-cell') text += ' | ';
            if (block) text += '\n';
          };
          visit(main);
          return part(text.replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim(), { title: document.title });
        }
        if (mode === 'html') return { found: true, html: (rootEl.outerHTML || '').slice(0, 120000) };
        if (mode === 'links') {
          const links = [...rootEl.querySelectorAll('a[href]')].slice(0, maxItems).map((a) => ({
            text: (a.innerText || a.textContent || '').trim(),
            href: a.href,
          }));
          return { found: true, count: links.length, links };
        }
        if (mode === 'table') {
          const table = rootEl.tagName === 'TABLE' ? rootEl : rootEl.querySelector('table');
          if (!table) return { found: false, reason: 'No table found.' };
          const headers = [...table.querySelectorAll('thead th, tr:first-child th')].map((th) => (th.innerText || th.textContent || '').trim());
          const bodyRows = [...table.querySelectorAll('tbody tr')].length
            ? [...table.querySelectorAll('tbody tr')]
            : [...table.querySelectorAll('tr')].slice(headers.length ? 1 : 0);
          const rows = bodyRows.slice(0, maxItems).map((tr) => [...tr.querySelectorAll('td, th')].map((cell) => (cell.innerText || cell.textContent || '').trim()));
          return { found: true, headers, row_count: rows.length, rows };
        }
        if (mode === 'form_values') {
          const fields = [...rootEl.querySelectorAll('input, select, textarea')].slice(0, maxItems).map((el) => {
            const type = (el.type || el.tagName).toLowerCase();
            const isSecret = type === 'password' || /token|secret|password|passwd/i.test(el.name || el.id || '') || el.hasAttribute('data-ai-sensitive');
            const label = (el.labels?.[0]?.innerText || el.getAttribute('aria-label') || el.placeholder || '').trim();
            return {
              tag: el.tagName.toLowerCase(),
              type,
              id: el.id || null,
              name: el.name || null,
              label,
              value: isSecret ? '[redacted]' : (type === 'checkbox' || type === 'radio' ? Boolean(el.checked) : el.value),
              disabled: Boolean(el.disabled),
            };
          });
          return { found: true, count: fields.length, fields };
        }
        return { found: false, reason: 'Unsupported mode' };
      }.toString()})(${JSON.stringify(p.selector || null)},${JSON.stringify(mode)},${maxItems},${Math.max(0, Number(p.offset) || 0)},${Math.min(120000, Number(p.max_chars) || (mode === 'article' ? 30000 : 120000))})`,
    });
    return response?.value ?? { found: false };
  }
  async function storage(p) {
    const tab = await prepare(p);
    const kind = p.kind || 'local';
    const action = p.action || 'get';
    if (kind === 'cookies') {
      if (!api.cookies) throw failure('UNSUPPORTED', 'Cookies API unavailable.');
      const url = tab.url;
      if (action === 'get') {
        const list = await api.cookies.getAll({ url });
        return { kind, count: list.length, items: list.filter((c) => !p.key || c.name === p.key).map((c) => ({ name: c.name, value: /token|secret|auth|session|pass/i.test(c.name) ? '[redacted]' : c.value, domain: c.domain, path: c.path, httpOnly: c.httpOnly, secure: c.secure })) };
      }
      if (action === 'set') {
        if (!p.key) throw failure('INVALID_ARGUMENT', 'Cookie key required.');
        await api.cookies.set({ url, name: p.key, value: String(p.value ?? '') });
        return { kind, action, key: p.key };
      }
      if (action === 'remove') {
        if (!p.key) throw failure('INVALID_ARGUMENT', 'Cookie key required.');
        await api.cookies.remove({ url, name: p.key });
        return { kind, action, key: p.key };
      }
      if (action === 'clear') {
        const list = await api.cookies.getAll({ url });
        for (const c of list) await api.cookies.remove({ url, name: c.name }).catch(() => {});
        return { kind, action, removed: list.length };
      }
    }
    const storeProp = kind === 'session' ? 'sessionStorage' : 'localStorage';
    const res = await evaluate({
      tab_id: p.tab_id,
      expression: `(${function (storeProp, action, key, value) {
        const store = window[storeProp];
        const redact = (k, v) => /token|secret|auth|password|passwd|session/i.test(k) ? '[redacted]' : v;
        if (action === 'get') {
          if (key) return { key, value: redact(key, store.getItem(key)) };
          const entries = {};
          for (let i = 0; i < store.length; i++) { const k = store.key(i); entries[k] = redact(k, store.getItem(k)); }
          return { count: store.length, items: entries };
        }
        if (action === 'set') { store.setItem(key, value ?? ''); return { ok: true, key }; }
        if (action === 'remove') { store.removeItem(key); return { ok: true, key }; }
        if (action === 'clear') { store.clear(); return { ok: true }; }
        throw new Error('Unsupported storage action');
      }.toString()})(${JSON.stringify(storeProp)},${JSON.stringify(action)},${JSON.stringify(p.key || null)},${JSON.stringify(p.value ?? null)})`,
    });
    return { kind, ...res?.value };
  }
  async function emulate(p) {
    await prepare(p); touch(p.tab_id);
    const target = { tabId: p.tab_id };
    if (p.viewport) {
      const metrics = { ...p.viewport, deviceScaleFactor: p.viewport.deviceScaleFactor || 1, mobile: Boolean(p.mobile) };
      await command(target, 'Emulation.setDeviceMetricsOverride', metrics);
    }
    if (p.touch !== undefined) await command(target, 'Emulation.setTouchEmulationEnabled', { enabled: p.touch });
    if (p.geolocation) await command(target, 'Emulation.setGeolocationOverride', { accuracy: 1, ...p.geolocation });
    if (p.timezone) await command(target, 'Emulation.setTimezoneOverride', { timezoneId: p.timezone });
    if (p.color_scheme) await command(target, 'Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: p.color_scheme }] });
    if (p.offline !== undefined || p.latency !== undefined) await command(target, 'Network.emulateNetworkConditions', { offline: p.offline || false, latency: p.latency || 0, downloadThroughput: p.download_throughput ?? -1, uploadThroughput: p.upload_throughput ?? -1 });
    return { applied: true };
  }
  async function dispatch(method, p = {}, check = checkpoint, meta = {}) {
    if (p.note && ['act', 'wait_for', 'assert', 'batch'].includes(method)) await onNote(p.tab_id, p.note, meta.client_id);
    switch (method) {
      case 'batch': {
        const started = Date.now();
        const checkBatch = async () => {
          await check();
          if (Date.now() - started >= (p.timeout_ms || 30000)) throw failure('TIMEOUT', 'Batch deadline reached; completed steps were not retried.');
        };
        prepared.set(p.tab_id, null);
        const results = [];
        const call = activeByTab.get(p.tab_id);
        if (call) call.batchResults = results;
        try {
          let mark = null;
          if (p.observe !== 'none' && p.steps.some((step) => step.type === 'act')) { await prepare(p, await followActions()); mark = await observeStart(p); }
          const result = await runBatch(p.steps, (step) => {
            const { type, ...args } = step;
            return dispatch(type === 'wait' ? 'wait_for' : type, { ...args, observe: 'none', tab_id: p.tab_id, allow_existing: p.allow_existing }, checkBatch, meta);
          }, checkBatch, results);
          if (mark) { const page = await observeEnd(p, mark, check); if (page) result.page = page; }
          if (result.passed && p.final_snapshot) result.snapshot = (await snapshot({ tab_id: p.tab_id, max_nodes: 200 })).text;
          return result;
        } finally { prepared.delete(p.tab_id); }
      }
      case 'snapshot': return snapshot(p);
      case 'find': await prepare(p); return snapshots.find(p);
      case 'record': return record(p, meta.client_id ?? null);
      case 'act': {
        const result = await actAndObserve(p, check);
        if (recorder.active(p.tab_id)) {
          const current = activeByTab.get(p.tab_id);
          if (p.observe === 'none') await sleep(150);
          await recordFrame(p.tab_id, current?.caption || await captionFor(p, p.uid ? references.get(p.tab_id, p.uid) : null));
          if (current) current.caption = null;
        }
        return result;
      }
      case 'screenshot': return screenshot(p);
      case 'wait_for': {
        const result = await wait({ ...p, client_id: meta.client_id }, check);
        await recordFrame(p.tab_id, null);
        return result;
      }
      case 'extract': return extract(p);
      case 'storage': return storage(p);
      case 'evaluate': {
        await prepare(p);
        const result = await evaluate(p);
        const serialized = JSON.stringify(result);
        return serialized.length > 200000 ? { truncated: true, preview: serialized.slice(0, 200000), total_length: serialized.length } : { result };
      }
      case 'assert': await prepare(p); return condition(p);
      case 'emulate': return emulate(p);
      case 'cdp': {
        await prepare(p);
        if (!/^(Accessibility|Animation|Audits|CSS|DOM|DOMDebugger|DOMSnapshot|Debugger|Emulation|Fetch|IO|Input|Inspector|Log|Network|Overlay|Page|Performance|Profiler|Runtime|Storage|Target)\.[A-Za-z]+$/.test(p.method)) throw failure('UNSUPPORTED', 'CDP domain is unavailable through this bridge.');
        if (p.method.startsWith('Target.')) throw failure('UNSUPPORTED', 'Use managed tab tools; target routing is owned by the bridge.');
        const { target } = await frameContext(p); touch(p.tab_id);
        const result = await command(target, p.method, p.params || {});
        return result;
      }
      case 'tab': {
        if (p.action === 'close_group') return tabLifecycle.closeGroup?.(p.group || 'AI') ?? { closed: 0 };
        if (p.action === 'close_mine') return tabLifecycle.closeMine?.(meta.client_id) ?? { closed: 0 };
        if (p.action === 'keep_open') return tabLifecycle.setKeepOpen?.(p.tab_id, p.keep_open !== false) ?? { tab_id: p.tab_id, keep_open: true };
        if (p.action === 'adopt') { await adopt(p.tab_id, meta.client_id, p.group); return { adopted: true }; }
        if (p.action === 'close' && dialogs.has(p.tab_id)) { await requireTab(p.tab_id, p.allow_existing); await api.tabs.remove(p.tab_id); return { tab_id: p.tab_id, action: 'close' }; }
        const tab = await prepare(p, p.action === 'activate');
        if (p.action === 'close') await api.tabs.remove(tab.id);
        const go = { reload: () => api.tabs.reload(tab.id), back: () => api.tabs.goBack(tab.id), forward: () => api.tabs.goForward(tab.id) }[p.action];
        if (go) { await leave(p, go); await recordFrame(tab.id, describeAction({ action: p.action })); }
        return { tab_id: tab.id, action: p.action };
      }
      case 'dialog': await requireTab(p.tab_id); await command({ tabId: p.tab_id }, 'Page.handleJavaScriptDialog', { accept: p.accept, promptText: p.text }); dialogs.delete(p.tab_id); return { handled: true };
      case 'downloads': return { downloads: [...downloads.values()].filter((d) => p.download_id === undefined || d.id === p.download_id) };
      case 'network_body': {
        await prepare(p);
        const target = { tabId: p.tab_id };
        if (p.session_id) {
          if (!sessions.has(`${p.tab_id}:${p.session_id}`)) throw failure('STALE_TARGET', 'Unknown frame session.');
          target.sessionId = p.session_id;
        }
        const body = await command(target, 'Network.getResponseBody', { requestId: p.request_id });
        const offset = p.offset || 0; const limit = p.max_chars || 64000;
        return { ...body, body: body.body.slice(offset, offset + limit), offset, total_length: body.body.length, truncated: body.body.length > offset + limit };
      }
      case 'network_mock':
        await prepare(p); touch(p.tab_id); rules.set(p.tab_id, p.rules || []);
        for (const target of allTargets(p.tab_id)) {
          if (p.rules?.length) await command(target, 'Fetch.enable', { patterns: p.rules.map((rule) => ({ urlPattern: rule.url_pattern, requestStage: 'Request' })) });
          else await command(target, 'Fetch.disable');
        }
        return { rules_count: p.rules?.length || 0 };
      case 'cleanup': return cleanup(meta.client_id ?? null);
      default: throw failure('UNSUPPORTED', `Unsupported method ${method}`);
    }
  }
  api.debugger.onEvent.addListener((source, method, p) => {
    if (method === 'Network.requestWillBeSent') {
      if (!inflightRequests.has(source.tabId)) inflightRequests.set(source.tabId, new Set());
      inflightRequests.get(source.tabId).add(p.requestId);
      lastNetworkActivity.set(source.tabId, Date.now());
    }
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      inflightRequests.get(source.tabId)?.delete(p.requestId);
      lastNetworkActivity.set(source.tabId, Date.now());
    }
    if (method === 'Input.dragIntercepted') dragData.set(source.tabId, p.data);
    if (method === 'Runtime.executionContextCreated' && p.context.auxData?.isDefault) {
      const key = sessionKey(source); if (!contexts.has(key)) contexts.set(key, new Map());
      contexts.get(key).set(p.context.auxData.frameId, p.context.id);
    }
    if (method === 'Runtime.executionContextDestroyed') {
      const values = contexts.get(sessionKey(source));
      for (const [frame, id] of values || []) if (id === p.executionContextId) values.delete(frame);
    }
    if (method === 'Page.downloadWillBegin') {
      pendingDownloadUrls.set(p.url, Date.now());
      const call = activeByTab.get(source.tabId); if (call) call.download = sanitize(p.suggestedFilename || 'download');
    }
    if (method === 'Runtime.exceptionThrown' || (method === 'Runtime.consoleAPICalled' && p.type === 'error')) {
      const entry = consoleErrors.get(source.tabId) || { total: 0, recent: [] };
      const text = method === 'Runtime.exceptionThrown' ? p.exceptionDetails?.exception?.description || p.exceptionDetails?.text : (p.args || []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
      entry.total++; entry.recent = [...entry.recent, sanitize(String(text || 'error').split('\n')[0]).slice(0, 200)].slice(-3);
      consoleErrors.set(source.tabId, entry);
    }
    if (method === 'Runtime.executionContextsCleared') { contexts.delete(sessionKey(source)); invalidate(source.tabId, (ref) => ref.target.sessionId === source.sessionId); }
    if (method === 'Page.frameNavigated' && !p.frame?.parentId && !source.sessionId) leaving.get(source.tabId)?.settle();
    if (method === 'Page.frameNavigated') invalidate(source.tabId, !p.frame?.parentId && !source.sessionId ? null : (ref) => ref.frame_id === p.frame.id);
    if (method === 'Target.attachedToTarget') {
      const target = { tabId: source.tabId, sessionId: p.sessionId };
      sessions.set(sessionKey(target), { target });
      Promise.all(['Page.enable', 'Runtime.enable', 'DOM.enable', 'Network.enable'].map((m) => command(target, m))).catch(() => {});
      if (rules.get(source.tabId)?.length) command(target, 'Fetch.enable', { patterns: rules.get(source.tabId).map((r) => ({ urlPattern: r.url_pattern, requestStage: 'Request' })) }).catch(() => {});
      command(target, 'Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
    }
    if (method === 'Target.detachedFromTarget') { sessions.delete(`${source.tabId}:${p.sessionId}`); contexts.delete(`${source.tabId}:${p.sessionId}`); invalidate(source.tabId, (ref) => ref.target.sessionId === p.sessionId); }
    const exit = method === 'Page.javascriptDialogOpening' && p.type === 'beforeunload' && leaving.get(source.tabId);
    if (exit) {
      exit.blocked = !exit.discard;
      command({ tabId: source.tabId }, 'Page.handleJavaScriptDialog', { accept: exit.discard }).catch(() => {}).then(() => { if (exit.blocked) exit.settle(); });
    } else if (method === 'Page.javascriptDialogOpening') {
      const dialog = { type: p.type, message: sanitize(p.message) };
      dialogs.set(source.tabId, dialog);
      activeByTab.get(source.tabId)?.onDialog?.(dialog);
    }
    if (method === 'Page.javascriptDialogClosed') dialogs.delete(source.tabId);
    if (method === 'Fetch.requestPaused') {
      const rule = (rules.get(source.tabId) || []).find((r) => new RegExp('^' + r.url_pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$').test(p.request.url));
      (async () => {
        if (rule?.delay_ms) await sleep(rule.delay_ms);
        if (rule?.fail) await command(source, 'Fetch.failRequest', { requestId: p.requestId, errorReason: rule.fail });
        else if (rule) await command(source, 'Fetch.fulfillRequest', { requestId: p.requestId, responseCode: rule.status || 200, responseHeaders: Object.entries(rule.headers || { 'Content-Type': 'application/json' }).map(([name, value]) => ({ name, value })), body: btoa(Array.from(new TextEncoder().encode(rule.body || ''), (b) => String.fromCharCode(b)).join('')) });
        else await command(source, 'Fetch.continueRequest', { requestId: p.requestId });
      })().catch(() => command(source, 'Fetch.continueRequest', { requestId: p.requestId }).catch(() => {}));
    }
  });
  api.debugger.onDetach.addListener(({ tabId }) => {
    invalidate(tabId);
    dialogs.delete(tabId);
    inflightRequests.delete(tabId);
    for (const key of contexts.keys()) if (key.startsWith(`${tabId}:`)) contexts.delete(key);
    for (const key of sessions.keys()) if (key.startsWith(`${tabId}:`)) sessions.delete(key);
  });
  api.tabs.onRemoved.addListener((tabId) => {
    references.forgetTab(tabId); dialogs.delete(tabId); heldTabs.delete(tabId); consoleErrors.delete(tabId); recorder.discard(tabId);
    changedTabs.delete(tabId);
    rules.delete(tabId);
    inflightRequests.delete(tabId);
    lastNetworkActivity.delete(tabId);
  });
  api.downloads.onCreated.addListener(async (item) => {
    await sleep(150);
    const timestamp = pendingDownloadUrls.get(item.url) || pendingDownloadUrls.get(item.finalUrl);
    if (!timestamp || Date.now() - timestamp > 10000) return;
    pendingDownloadUrls.delete(item.url); pendingDownloadUrls.delete(item.finalUrl);
    const [latest] = await api.downloads.search({ id: item.id });
    downloads.set(item.id, { id: item.id, filename: sanitize(latest?.filename || item.filename), url: sanitize(item.url), state: latest?.state || item.state, error: latest?.error });
    if (downloads.size > 100) downloads.delete(downloads.keys().next().value);
    for (const [url, at] of pendingDownloadUrls) if (Date.now() - at > 10000) pendingDownloadUrls.delete(url);
  });
  api.downloads.onChanged.addListener((delta) => { if (downloads.has(delta.id)) Object.assign(downloads.get(delta.id), { ...(delta.state ? { state: delta.state.current } : {}), ...(delta.error ? { error: delta.error.current } : {}) }); });
  function noteNewTab(openerTabId, tabId) { activeByTab.get(openerTabId)?.newTabs.push(tabId); }
  // Element the user picked in the page: give it a uid the agent can use directly.
  async function describePicked(tabId, backendNodeId, sessionId) {
    const { nodes } = await snapshots.collect({ tab_id: tabId });
    const known = nodes.find((node) => { const ref = references.get(tabId, node.uid); return ref.backendNodeId === backendNodeId && ref.target.sessionId === sessionId; });
    if (known) return { uid: known.uid, element: formatNode(known, { uid: false }) };
    const target = { tabId, ...(sessionId ? { sessionId } : {}) };
    const { node } = await command(target, 'DOM.describeNode', { backendNodeId });
    const frame = (await frames(tabId)).find((item) => item.target.sessionId === sessionId);
    const ref = { target, backendNodeId, frame_id: frame?.frame_id, contextId: undefined };
    const text = await call(ref, function () { return (this.innerText || this.getAttribute?.('alt') || '').trim().replace(/\s+/g, ' ').slice(0, 80); }).catch(() => '');
    ref.label = sanitize(text);
    return { uid: references.register(tabId, ref), element: `${node.localName || node.nodeName}${text ? ` ${JSON.stringify(sanitize(text))}` : ''}` };
  }
  return { dispatch, queue, control, status, cleanup, invalidate, dialogs, cancelCall, cancelAll, forgetClient, holdTab, noteNewTab, describePicked, targets: allTargets, recordings: recorder.list };
}

export function webUrl(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw failure('UNSUPPORTED_URL', 'Only HTTP and HTTPS navigation is supported.');
  return url.href;
}
