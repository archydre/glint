import assert from 'node:assert/strict';
import test from 'node:test';
import { clickAt, nodeCenter, setActivityOverlay } from '../extension/pointer.js';

test('maps the accessibility UID to the center of its rendered box', async () => {
  const calls = [];
  const debuggerApi = {
    sendCommand: async (_target, command, params) => {
      calls.push({ command, params });
      return { model: { content: [10, 20, 30, 20, 30, 40, 10, 40] } };
    },
  };

  assert.deepEqual(await nodeCenter(debuggerApi, 5, '42'), { x: 20, y: 30 });
  assert.deepEqual(calls[0], { command: 'DOM.getBoxModel', params: { backendNodeId: 42 } });
});

test('a click emits visible marker code and real browser mouse events in order', async () => {
  const calls = [];
  const debuggerApi = {
    sendCommand: async (_target, command, params) => {
      calls.push({ command, params });
      if (command === 'Runtime.evaluate') return { result: { value: true } };
      return {};
    },
  };

  const visible = await clickAt(debuggerApi, 5, 100, 200, 0, { steps: 1 });

  assert.equal(visible, true);
  assert.match(calls[0].params.expression, /data-glint-pointer/);
  assert.deepEqual(
    calls.filter((call) => call.command === 'Input.dispatchMouseEvent').map((call) => call.params.type),
    ['mouseMoved', 'mousePressed', 'mouseReleased'],
  );
  assert.deepEqual(calls[1].params, { type: 'mouseMoved', x: 100, y: 200, button: 'none', buttons: 0 });
});

test('setActivityOverlay injects border glow and group badge cleanly', async () => {
  const calls = [];
  const debuggerApi = {
    sendCommand: async (_target, command, params) => {
      calls.push({ command, params });
      return { result: { value: true } };
    },
  };

  const shown = await setActivityOverlay(debuggerApi, 7, {
    active: true,
    label: 'DEMO-1 · clicking',
    colorHex: '#a855f7',
    glowEnabled: true,
  });
  assert.equal(shown, true);
  assert.match(calls[0].params.expression, /data-glint-glow/);
  assert.match(calls[0].params.expression, /glintEdgePulse/);
  assert.match(calls[0].params.expression, /DEMO-1/);

  const standbyShown = await setActivityOverlay(debuggerApi, 7, {
    active: false,
    mode: 'standby',
    label: 'DEMO-1 · in session',
    colorHex: '#a855f7',
    glowEnabled: true,
    fadeAfterMs: 0,
  });
  assert.equal(standbyShown, true);
  assert.match(calls[1].params.expression, /glintEdgeStandby/);
  assert.match(calls[1].params.expression, /"standby"/);
  assert.match(calls[1].params.expression, /in session/);
});
