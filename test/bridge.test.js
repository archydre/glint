import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { BrowserBridge, extensionIdFromPublicKey } from '../src/bridge.js';
import manifest from '../extension/manifest.json' with { type: 'json' };

const extensionId = 'a'.repeat(32);

test('manifest key derives the fixed extension origin', () => {
  assert.equal(extensionIdFromPublicKey(manifest.key), 'moeakdbeadbeajkbhlgeaedheligngpe');
});

async function startBridge() {
  const bridge = new BrowserBridge({ extensionId, port: 0, token: 'test-pairing-token' });
  await bridge.start();
  const address = bridge.address();
  return { bridge, url: `ws://127.0.0.1:${address.port}/bridge` };
}

async function connectExtension(url) {
  const socket = new WebSocket(url, { origin: `chrome-extension://${extensionId}` });
  await once(socket, 'open');
  socket.send(JSON.stringify({ type: 'hello', version: 'test', token: 'test-pairing-token' }));
  const [rawAck] = await once(socket, 'message');
  assert.equal(JSON.parse(rawAck.toString()).type, 'hello_ack');
  return socket;
}

test('accepts only the configured extension origin', async (t) => {
  const { bridge, url } = await startBridge();
  t.after(() => bridge.close());

  const socket = new WebSocket(url, { origin: 'https://example.test' });
  socket.on('error', () => {});
  const [, response] = await once(socket, 'unexpected-response');
  assert.equal(response.statusCode, 403);
  assert.equal(bridge.status().connected, false);
});

test('relays a request to the extension and resolves its response', async (t) => {
  const { bridge, url } = await startBridge();
  t.after(() => bridge.close());
  const socket = await connectExtension(url);
  t.after(() => socket.close());

  const requestPromise = bridge.request('tabs', { includeExisting: false });
  const [rawMessage] = await once(socket, 'message');
  const request = JSON.parse(rawMessage.toString());
  assert.equal(request.type, 'request');
  assert.equal(request.method, 'tabs');
  assert.deepEqual(request.params, { includeExisting: false });

  socket.send(JSON.stringify({
    type: 'response',
    requestId: request.requestId,
    result: [{ tabId: 7, title: 'Local app', url: 'http://127.0.0.1/' }],
  }));

  assert.deepEqual(await requestPromise, [
    { tabId: 7, title: 'Local app', url: 'http://127.0.0.1/' },
  ]);
  assert.equal(bridge.status().connected, true);
});

test('reports disconnection rather than hanging when the extension is absent', async (t) => {
  const { bridge } = await startBridge();
  t.after(() => bridge.close());
  await assert.rejects(bridge.request('tabs', {}, 50), /extension is not connected/i);
});

test('rejects an invalid pairing token and prevents an authenticated takeover', async (t) => {
  const { bridge, url } = await startBridge(); t.after(() => bridge.close());
  const bad = new WebSocket(url, { origin: `chrome-extension://${extensionId}` });
  await once(bad, 'open');
  bad.send(JSON.stringify({ type: 'hello', token: 'wrong-token', version: 'test' }));
  assert.equal((await once(bad, 'close'))[0], 1008);
  assert.equal(bridge.status().connected, false);
  const first = await connectExtension(url); t.after(() => first.close());
  const other = new WebSocket(url, { origin: `chrome-extension://${extensionId}` }); await once(other, 'open');
  other.send(JSON.stringify({ type: 'hello', token: 'test-pairing-token', version: 'test' }));
  assert.equal((await once(other, 'close'))[0], 1013);
  assert.equal(bridge.status().connected, true);
});

test('preserves browser error codes and rejects outstanding requests on disconnect', async (t) => {
  const { bridge, url } = await startBridge(); t.after(() => bridge.close());
  const socket = await connectExtension(url);
  const response = bridge.request('act', {});
  const [raw] = await once(socket, 'message');
  socket.send(JSON.stringify({ type: 'response', requestId: JSON.parse(raw).requestId, error: { code: 'STALE_TARGET', message: 'Refresh snapshot' } }));
  await assert.rejects(response, { code: 'STALE_TARGET' });
  const pending = bridge.request('snapshot');
  const rejected = assert.rejects(pending, /disconnected/);
  socket.close(); await rejected;
});
