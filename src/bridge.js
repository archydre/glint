import { timingSafeEqual, randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { WebSocketServer, WebSocket } from 'ws';

export function extensionIdFromPublicKey(base64PublicKey) {
  const der = Buffer.from(base64PublicKey, 'base64');
  const digest = createHash('sha256').update(der).digest().subarray(0, 16);
  return [...digest]
    .map((byte) => [...byte.toString(16).padStart(2, '0')]
      .map((hex) => String.fromCharCode(97 + Number.parseInt(hex, 16)))
      .join(''))
    .join('');
}

export class BrowserBridge extends EventEmitter {
  constructor({ extensionId, host = '127.0.0.1', port = 47655, requestTimeoutMs = 65_000, token }) {
    super();
    if (!/^[a-p]{32}$/.test(extensionId ?? '')) {
      throw new TypeError('extensionId must be a 32-character Chrome extension ID.');
    }
    if (typeof token !== 'string' || token.length < 16) throw new TypeError('A pairing token of at least 16 characters is required.');
    this.token = token;
    this.extensionId = extensionId;
    this.host = host;
    this.port = port;
    this.requestTimeoutMs = requestTimeoutMs;
    this.socket = null;
    this.extensionInfo = null;
    this.connectedAt = null;
    this.pending = new Map();
    this.server = null;
  }

  async start() {
    if (this.server) return this.address();
    this.server = new WebSocketServer({
      host: this.host,
      port: this.port,
      path: '/bridge',
      maxPayload: 24_000_000,
      verifyClient: ({ origin, req }, done) => {
        const path = new URL(req.url, 'http://127.0.0.1').pathname;
        if (origin !== `chrome-extension://${this.extensionId}` || path !== '/bridge') {
          done(false, 403, 'Forbidden');
          return;
        }
        done(true);
      },
    });
    this.server.on('connection', (socket) => this.#accept(socket));
    await new Promise((resolve, reject) => {
      this.server.once('listening', resolve);
      this.server.once('error', reject);
    });
    return this.address();
  }

  address() {
    return this.server?.address() ?? null;
  }

  status() {
    return {
      connected: this.socket?.readyState === WebSocket.OPEN && this.extensionInfo !== null,
      extensionVersion: this.extensionInfo?.version ?? null,
      connectedAt: this.connectedAt,
    };
  }

  request(method, params = {}, timeoutMs = this.requestTimeoutMs, meta = {}) {
    if (!this.status().connected) {
      return Promise.reject(new Error('Browser extension is not connected.'));
    }
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error(`Browser extension timed out while handling ${method}.`));
      }, timeoutMs);
      this.pending.set(requestId, { resolve, reject, timeout });
      try {
        const payload = { type: 'request', requestId, method, params };
        if (meta?.client_id) payload.client_id = meta.client_id;
        this.socket.send(JSON.stringify(payload));
      } catch (error) {
        clearTimeout(timeout);
        this.pending.delete(requestId);
        reject(error);
      }
    });
  }

  async close() {
    const socket = this.socket;
    this.socket = null;
    this.extensionInfo = null;
    for (const client of this.server?.clients ?? []) client.terminate();
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timeout);
      pending.reject(new Error('Browser bridge stopped.'));
      this.pending.delete(requestId);
    }
    if (this.server) {
      const server = this.server;
      this.server = null;
      await new Promise((resolve) => server.close(resolve));
    }
  }

  #accept(socket) {
    const authenticationTimer = setTimeout(() => socket.close(1008, 'Pairing required'), 5000);
    socket.once('close', () => clearTimeout(authenticationTimer));
    socket.on('authenticated', () => clearTimeout(authenticationTimer));
    socket.on('message', (raw) => this.#handleMessage(socket, raw));
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.extensionInfo = null;
      this.connectedAt = null;
      for (const [requestId, pending] of this.pending) {
        clearTimeout(pending.timeout);
        pending.reject(new Error('Browser extension disconnected.'));
        this.pending.delete(requestId);
      }
      this.emit('disconnected');
    });
    socket.on('error', (error) => this.emit('bridge-error', error));
  }

  #handleMessage(socket, raw) {
    let message;
    try {
      message = JSON.parse(raw.toString());
    } catch {
      socket.close(1007, 'Invalid JSON');
      return;
    }
    if (message.type === 'hello') {
      const supplied = Buffer.from(typeof message.token === 'string' ? message.token : '');
      const expected = Buffer.from(this.token);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        socket.close(1008, 'Invalid pairing token');
        return;
      }
      if (this.socket && this.socket !== socket && this.socket.readyState === WebSocket.OPEN) {
        socket.close(1013, 'Controller already connected');
        return;
      }
      this.socket = socket;
      socket.emit('authenticated');
      this.extensionInfo = {
        version: typeof message.version === 'string' ? message.version : 'unknown',
      };
      this.connectedAt = new Date().toISOString();
      socket.send(JSON.stringify({ type: 'hello_ack', protocolVersion: 1 }));
      this.emit('connected', this.status());
      return;
    }
    if (socket !== this.socket) return;
    if (message.type !== 'response' || typeof message.requestId !== 'string') return;
    const pending = this.pending.get(message.requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    this.pending.delete(message.requestId);
    if (message.error) {
      const error = new Error(typeof message.error === 'object' ? message.error.message : String(message.error));
      error.code = message.error.code || 'BROWSER_ERROR';
      pending.reject(error);
    }
    else pending.resolve(message.result);
  }
}
