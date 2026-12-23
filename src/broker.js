import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { BrowserBridge, extensionIdFromPublicKey } from './bridge.js';
import { runtimeConfiguration } from './runtime.js';
import { VERSION } from './version.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'extension/manifest.json'), 'utf8'));
const extensionId = extensionIdFromPublicKey(manifest.key);
const runtime = runtimeConfiguration();
const bridgePort = Number(process.env.GLINT_PORT || process.env.BRAVE_DEBUGGER_PORT || 47651);
const brokerPort = Number(process.env.GLINT_BROKER_PORT || process.env.BRAVE_DEBUGGER_BROKER_PORT || 47652);
const bridge = new BrowserBridge({ extensionId, port: bridgePort, token: runtime.token });
const activeClients = new Map();
let broker;
let closing = false;

function equalToken(value) {
  const supplied = Buffer.from(typeof value === 'string' ? value : '');
  const expected = Buffer.from(runtime.token);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
function send(socket, message) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}
async function handle(socket, message) {
  const clientId = message.client_id || activeClients.get(socket) || null;
  if (message.method === 'status') {
    const local = { ...bridge.status(), broker_version: VERSION };
    if (!local.connected) return { ...local, connected: false, ownedTabCount: 0, tabGroup: null, groups: [], capabilities: [], dialogs: [], follow_actions: false, activity_glow: true, auto_close_on_disconnect: true, active_clients: activeClients.size };
    return { ...local, ...(await bridge.request('status', message.params || {}, undefined, { client_id: clientId })), active_clients: activeClients.size };
  }
  return bridge.request(message.method, message.params || {}, undefined, { client_id: clientId });
}

async function shutdown() {
  if (closing) return;
  closing = true;
  for (const client of broker?.clients || []) client.close(1001, 'Shared browser broker stopping');
  if (broker) await new Promise((resolve) => broker.close(resolve));
  await bridge.close();
}

try {
  await bridge.start();
  broker = new WebSocketServer({
    host: '127.0.0.1', port: brokerPort, path: '/mcp', maxPayload: 24_000_000,
    verifyClient: ({ origin, req }, done) => {
      const remote = req.socket.remoteAddress;
      const local = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
      const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
      if (!local || pathname !== '/mcp' || (origin && origin !== 'null')) { done(false, 403, 'Forbidden'); return; }
      done(true);
    },
  });
  broker.on('connection', (socket) => {
    let authenticated = false;
    const timer = setTimeout(() => socket.close(1008, 'Broker authentication required'), 5000);
    socket.on('close', () => {
      clearTimeout(timer);
      const clientId = activeClients.get(socket);
      activeClients.delete(socket);
      if (!closing && clientId && ![...activeClients.values()].includes(clientId) && bridge.status().connected) {
        bridge.request('client_disconnected', { client_id: clientId }, 10000, { client_id: clientId }).catch(() => {});
      }
    });
    socket.on('message', async (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { socket.close(1007, 'Invalid JSON'); return; }
      if (!authenticated) {
        if (message.type !== 'hello' || !equalToken(message.token)) { socket.close(1008, 'Invalid broker credentials'); return; }
        const clientId = typeof message.client_id === 'string' && message.client_id.trim() ? message.client_id.trim() : randomUUID();
        activeClients.set(socket, clientId);
        authenticated = true; clearTimeout(timer); send(socket, { type: 'hello_ack', version: VERSION, client_id: clientId }); return;
      }
      if (message.type !== 'request' || typeof message.requestId !== 'string' || typeof message.method !== 'string') return;
      try { send(socket, { type: 'response', requestId: message.requestId, result: await handle(socket, message) }); }
      catch (error) { send(socket, { type: 'response', requestId: message.requestId, error: { code: error.code || 'BROWSER_ERROR', message: error.message || String(error) } }); }
    });
  });
  await new Promise((resolve, reject) => { broker.once('listening', resolve); broker.once('error', reject); });
  console.error(`AI Browser shared broker ready on 127.0.0.1:${broker.address().port}`);
} catch (error) {
  console.error(`AI Browser shared broker failed: ${error.code === 'EADDRINUSE' ? 'A broker is already running.' : error.message}`);
  await shutdown(); process.exitCode = 1;
}

process.once('SIGINT', async () => { await shutdown(); process.exit(0); });
process.once('SIGTERM', async () => { await shutdown(); process.exit(0); });
