import assert from 'node:assert/strict';
import test from 'node:test';
import { createController } from '../extension/controller.js';

function createFakeApi() {
  const listeners = { debuggerEvent: [], debuggerDetach: [], tabRemoved: [], downloadCreated: [], downloadChanged: [] };
  return {
    listeners,
    tabs: {
      get: async (tabId) => ({ id: tabId, windowId: 1, url: 'https://example.test/app', active: false }),
      update: async (tabId) => ({ id: tabId, windowId: 1 }),
      remove: async () => {},
      onRemoved: { addListener: (fn) => listeners.tabRemoved.push(fn) },
    },
    windows: { update: async () => {} },
    debugger: {
      sendCommand: async (_target, method, params) => {
        if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'f1', url: 'https://example.test/app' }, childFrames: [] } };
        if (method === 'Runtime.evaluate') {
          if (params.expression.includes('innerText')) return { result: { value: 'hello' } };
          return { result: { value: true } };
        }
        return {};
      },
      onEvent: { addListener: (fn) => listeners.debuggerEvent.push(fn) },
      onDetach: { addListener: (fn) => listeners.debuggerDetach.push(fn) },
    },
    downloads: {
      onCreated: { addListener: (fn) => listeners.downloadCreated.push(fn) },
      onChanged: { addListener: (fn) => listeners.downloadChanged.push(fn) },
      search: async () => [],
    },
  };
}

test('per-tab queues run distinct tabs concurrently while serializing same-tab actions', async () => {
  const api = createFakeApi();
  let tab1Started = false;
  let tab2CompletedBeforeTab1 = false;
  let releaseTab1;
  const tab1Gate = new Promise((resolve) => { releaseTab1 = resolve; });

  const controller = createController({
    api,
    requireTab: async (tabId) => ({ id: tabId, windowId: 1, url: 'https://example.test', mcpOwned: true }),
    ensureDebugger: async () => {},
    adopt: async () => {},
    diagnostics: async () => ({ entries: [], requests: [] }),
  });

  const p1 = controller.queue('evaluate', { tab_id: 10 }, async () => {
    tab1Started = true;
    await tab1Gate;
    return 'tab1-done';
  });
  const p2 = controller.queue('evaluate', { tab_id: 20 }, async () => {
    if (tab1Started) tab2CompletedBeforeTab1 = true;
    return 'tab2-done';
  });

  const r2 = await p2;
  assert.equal(r2, 'tab2-done');
  assert.equal(tab2CompletedBeforeTab1, true);
  releaseTab1();
  assert.equal(await p1, 'tab1-done');
});

test('controller routes tab lifecycle actions and network_idle', async () => {
  const api = createFakeApi();
  const lifecycleCalls = [];
  const controller = createController({
    api,
    requireTab: async (tabId) => ({ id: tabId, windowId: 1, url: 'https://example.test', mcpOwned: true }),
    ensureDebugger: async () => {},
    adopt: async () => {},
    diagnostics: async () => ({ entries: [], requests: [] }),
    tabLifecycle: {
      closeGroup: async (group) => { lifecycleCalls.push(['close_group', group]); return { closed: 2 }; },
      closeMine: async (clientId) => { lifecycleCalls.push(['close_mine', clientId]); return { closed: 1 }; },
      setKeepOpen: async (tabId, keep) => { lifecycleCalls.push(['keep_open', tabId, keep]); return { tab_id: tabId, keep_open: keep }; },
    },
  });

  await controller.dispatch('tab', { action: 'close_group', group: 'DEMO-1' }, async () => {}, { client_id: 'c1' });
  await controller.dispatch('tab', { action: 'close_mine' }, async () => {}, { client_id: 'c1' });
  await controller.dispatch('tab', { action: 'keep_open', tab_id: 10, keep_open: true }, async () => {}, { client_id: 'c1' });

  assert.deepEqual(lifecycleCalls, [
    ['close_group', 'DEMO-1'],
    ['close_mine', 'c1'],
    ['keep_open', 10, true],
  ]);

  // Simulate request start & finish -> network_idle succeeds once idle window elapses
  api.listeners.debuggerEvent[0]({ tabId: 10 }, 'Network.requestWillBeSent', { requestId: 'req1' });
  const busy = await controller.dispatch('assert', { tab_id: 10, condition: 'network_idle', idle_ms: 100 });
  assert.equal(busy.passed, false);
  api.listeners.debuggerEvent[0]({ tabId: 10 }, 'Network.loadingFinished', { requestId: 'req1' });
  await new Promise((r) => setTimeout(r, 120));
  const idle = await controller.dispatch('assert', { tab_id: 10, condition: 'network_idle', idle_ms: 100 });
  assert.equal(idle.passed, true);
});

test('controller keeps standby session overlay between actions until session finishes or keep_open releases it', async () => {
  const api = createFakeApi();
  const evalExprs = [];
  api.debugger.sendCommand = async (_target, method, params) => {
    if (method === 'Runtime.evaluate') {
      evalExprs.push(params.expression || '');
      return { result: { value: true } };
    }
    return {};
  };

  let hold = true;
  const controller = createController({
    api,
    requireTab: async (tabId) => ({ id: tabId, windowId: 1, url: 'https://example.test', mcpOwned: true }),
    ensureDebugger: async () => {},
    adopt: async () => {},
    getTabOverlay: async () => ({ groupTitle: 'DEMO-2', colorHex: '#3b82f6', glowEnabled: true, holdSession: hold }),
    tabLifecycle: {
      setKeepOpen: async (tabId, keep) => { hold = !keep; return { tab_id: tabId, keep_open: keep }; },
      finishSession: async () => { hold = false; },
    },
    diagnostics: async () => ({ entries: [], requests: [] }),
  });

  await controller.queue('snapshot', { tab_id: 10 }, async () => ({ ok: true }));
  assert.equal(evalExprs.length, 2);
  assert.match(evalExprs[0], /"active"/);
  assert.match(evalExprs[1], /"standby"/);
  assert.match(evalExprs[1], /em sessão/);

  await controller.queue('tab', { action: 'keep_open', tab_id: 10, keep_open: true }, (check) =>
    controller.dispatch('tab', { action: 'keep_open', tab_id: 10, keep_open: true }, check, { client_id: 'c1' }),
  );
  assert.match(evalExprs[3], /"done"/);
  assert.match(evalExprs[3], /concluído/);
});
