import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { VERSION } from './version.js';

const directory = path.dirname(fileURLToPath(import.meta.url));
const brokerScript = path.join(directory, 'broker.js');
const brokerPort = Number(process.env.GLINT_BROKER_PORT || process.env.BRAVE_DEBUGGER_BROKER_PORT || 47652);
const brokerUrl = `ws://127.0.0.1:${brokerPort}/mcp`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connectSocket(token, clientId, timeoutMs = 1500) {
  const socket = new WebSocket(brokerUrl, { handshakeTimeout: timeoutMs });
  const established = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Local browser broker handshake timed out.')), timeoutMs);
    const fail = (error) => { clearTimeout(timer); reject(error); };
    socket.once('open', () => {
      socket.send(JSON.stringify({ type: 'hello', token, client_id: clientId, version: VERSION }));
    });
    socket.once('message', (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); }
      catch { fail(new Error('Invalid local browser broker handshake.')); return; }
      if (message.type !== 'hello_ack') { fail(new Error(message.error?.message || 'Local browser broker rejected the connection.')); return; }
      clearTimeout(timer); socket.brokerVersion = message.version; resolve(socket);
    });
    socket.once('error', fail);
    socket.once('close', () => fail(new Error('Local browser broker closed during handshake.')));
  });
  try { return await established; }
  catch (error) { socket.terminate(); throw error; }
}

// Asks a running broker for its status without starting one.
export async function probeBroker(token) {
  const socket = await connectSocket(token, `doctor-${randomUUID()}`);
  try {
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Broker status timed out.')), 3000);
      socket.on('message', (raw) => {
        const message = JSON.parse(raw.toString());
        if (message.requestId !== 'doctor') return;
        clearTimeout(timer);
        resolve({ broker: socket.brokerVersion, extension: message.result?.extensionVersion || null });
      });
      socket.send(JSON.stringify({ type: 'request', requestId: 'doctor', method: 'status', params: {} }));
    });
  } finally { socket.close(); }
}

export async function connectBrowserBroker(token, { clientId = randomUUID() } = {}) {
  let socket;
  let connecting;
  const pending = new Map();

  function attach(current) {
    current.on('message', (raw) => {
      let message;
      try { message = JSON.parse(raw.toString()); } catch { current.close(1007, 'Invalid JSON'); return; }
      if (message.type !== 'response' || typeof message.requestId !== 'string') return;
      const request = pending.get(message.requestId);
      if (!request) return;
      pending.delete(message.requestId); clearTimeout(request.timer);
      if (message.error) {
        request.reject(Object.assign(new Error(String(message.error.message || message.error)), { code: message.error.code || 'BROWSER_ERROR' }));
      } else request.resolve(message.result);
    });
    current.on('close', () => {
      if (socket !== current) return;
      socket = null;
      connecting = null;
      for (const [id, request] of pending) {
        clearTimeout(request.timer); request.reject(new Error('Local browser broker disconnected.')); pending.delete(id);
      }
    });
    current.on('error', () => {});
  }

  async function ensureConnected() {
    if (socket?.readyState === WebSocket.OPEN) return socket;
    if (connecting) return connecting;
    connecting = (async () => {
      let lastError;
      const deadline = Date.now() + 15000;
      let spawned = false;
      while (Date.now() < deadline) {
        try {
          const current = await connectSocket(token, clientId);
          socket = current; attach(current); return current;
        } catch (error) {
          lastError = error;
          if (!spawned) {
            spawned = true;
            const child = spawn(process.execPath, [brokerScript], {
              cwd: path.resolve(directory, '..'),
              detached: true,
              stdio: 'ignore',
              env: process.env,
            });
            child.once('error', () => {});
            child.unref();
          }
          await sleep(150);
        }
      }
      throw new Error(`Unable to connect to the shared browser broker: ${lastError?.message || 'startup timeout'}`);
    })().finally(() => { connecting = null; });
    return connecting;
  }

  await ensureConnected();
  return {
    clientId,
    async request(method, params = {}, timeoutMs = 65000) {
      const current = await ensureConnected();
      const requestId = randomUUID();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`Browser broker timed out while handling ${method}.`)); }, timeoutMs);
        pending.set(requestId, { resolve, reject, timer });
        try { current.send(JSON.stringify({ type: 'request', requestId, method, params, client_id: clientId })); }
        catch (error) { clearTimeout(timer); pending.delete(requestId); reject(error); }
      });
    },
    async close() {
      const current = socket; socket = null;
      if (current && current.readyState < WebSocket.CLOSING) current.close(1000, 'MCP client disconnected');
      for (const [id, request] of pending) { clearTimeout(request.timer); request.reject(new Error('MCP client disconnected.')); pending.delete(id); }
    },
  };
}
