import assert from 'node:assert/strict';
import test from 'node:test';
import { ensureTabGroup, groupColorForTitle } from '../extension/grouping.js';

test('adds new MCP tabs to the saved group in the same window', async () => {
  const calls = [];
  const api = {
    storage: { session: { get: async () => ({ group: { groupId: 8, windowId: 3 } }), set: async () => {} } },
    tabGroups: {
      get: async () => ({ id: 8, windowId: 3 }),
      update: async (...args) => calls.push(['update', ...args]),
    },
    tabs: { group: async (args) => { calls.push(['group', args]); return 8; } },
  };

  const groupId = await ensureTabGroup({ api, tabId: 24, windowId: 3, storageKey: 'group', title: 'Brave Debugger MCP' });

  assert.equal(groupId, 8);
  assert.deepEqual(calls, [
    ['group', { tabIds: [24], groupId: 8 }],
    ['update', 8, { title: 'Brave Debugger MCP', color: 'blue', collapsed: false }],
  ]);
});

test('creates a fresh group when the saved window group no longer exists', async () => {
  const calls = [];
  const stored = {};
  const api = {
    storage: { session: { get: async () => ({ group: { groupId: 8, windowId: 3 } }), set: async (value) => Object.assign(stored, value) } },
    tabGroups: {
      get: async () => { throw new Error('No group'); },
      update: async (...args) => calls.push(['update', ...args]),
    },
    tabs: { group: async (args) => { calls.push(['group', args]); return 14; } },
  };

  const groupId = await ensureTabGroup({ api, tabId: 25, windowId: 9, storageKey: 'group', title: 'Brave Debugger MCP' });

  assert.equal(groupId, 14);
  assert.deepEqual(stored.group, { groupId: 14, windowId: 9 });
  assert.deepEqual(calls, [
    ['group', { tabIds: [25] }],
    ['update', 14, { title: 'Brave Debugger MCP', color: 'blue', collapsed: false }],
  ]);
});

test('moves a popup from another window into the saved AI group', async () => {
  const events = [];
  const api = {
    storage: { session: { get: async () => ({ group: { groupId: 9, windowId: 1 } }) } },
    tabGroups: { get: async () => ({ id: 9, windowId: 1 }), update: async () => {} },
    tabs: { move: async (id, params) => events.push(['move', id, params]), group: async (params) => events.push(['group', params]) },
  };
  assert.equal(await ensureTabGroup({ api, tabId: 22, windowId: 2, storageKey: 'group', title: 'AI' }), 9);
  assert.deepEqual(events, [['move', 22, { windowId: 1, index: -1 }], ['group', { tabIds: [22], groupId: 9 }]]);
});

test('reuses an existing tab group matched by title instead of creating duplicates', async () => {
  const calls = [];
  const api = {
    storage: { session: { get: async () => ({}), set: async () => {} } },
    tabGroups: {
      query: async () => [{ id: 42, title: 'DEMO-1', windowId: 1, color: 'purple', collapsed: false }],
      update: async (...args) => calls.push(['update', ...args]),
    },
    tabs: {
      move: async (...args) => calls.push(['move', ...args]),
      group: async (args) => { calls.push(['group', args]); return 42; },
    },
  };

  const color = groupColorForTitle('DEMO-1');
  const groupId = await ensureTabGroup({ api, tabId: 99, windowId: 1, storageKey: 'g:DEMO-1', title: 'DEMO-1', color });
  assert.equal(groupId, 42);
  assert.equal(calls.filter(([kind]) => kind === 'group' && !calls[0][1].groupId).length, 0);
  assert.equal(calls[0][0], 'group');
  assert.equal(calls[0][1].groupId, 42);
  assert.notEqual(groupColorForTitle('DEMO-1'), '');
});
