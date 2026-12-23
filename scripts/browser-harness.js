import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import net from 'node:net';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function poll(fn, timeout = 10000) {
  const start = Date.now(); let error;
  while (Date.now() - start < timeout) {
    try { const result = await fn(); if (result) return result; } catch (e) { error = e; }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for browser condition${error ? ': ' + error.message : ''}`);
}
export class CDP {
  constructor(socket) {
    this.socket = socket; this.sequence = 0; this.pending = new Map();
    socket.on('message', (raw) => {
      const message = JSON.parse(raw); const pending = this.pending.get(message.id);
      if (pending) { this.pending.delete(message.id); clearTimeout(pending.timer); message.error ? pending.reject(new Error(message.error.message)) : pending.resolve(message.result); }
    });
    socket.on('close', () => { for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('CDP closed')); } this.pending.clear(); });
  }
  static async connect(url) { const socket = new WebSocket(url); await once(socket, 'open'); return new CDP(socket); }
  send(method, params = {}, sessionId) {
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 10000);
      this.pending.set(id, { resolve, reject, timer }); this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
}
export async function launchHarness(t) {
  const root = path.resolve(import.meta.dirname, '..');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-browser-test-'));
  const fixture = await fs.readFile(path.join(root, 'test/fixtures/page.html'), 'utf8');
  const frame = createServer((_req, res) => { res.setHeader('Content-Type', 'text/html'); res.end('<html><body><input id="frame-input"><button id="frame-button" onclick="this.textContent=\'Frame clicked\'">Frame button</button></body></html>'); });
  frame.listen(0, '0.0.0.0'); await once(frame, 'listening');
  const web = createServer((req, res) => {
    if (req.url === '/api') { res.setHeader('Content-Type', 'application/json'); return res.end('{"real":true}'); }
    if (req.url === '/hang') return undefined; // never answers, like a long poll
    if (req.url === '/stream') { res.setHeader('Content-Type', 'text/event-stream'); return res.write('data: 1\n\n'); }
    if (req.url === '/slow.css') { setTimeout(() => res.end('body{}'), 900); return undefined; }
    if (req.url === '/slow') { res.setHeader('Content-Type', 'text/html'); return res.end('<link rel="stylesheet" href="/slow.css">' + fixture.replaceAll('FRAME_PORT', frame.address().port)); }
    if (req.url === '/download') { res.setHeader('Content-Disposition', 'attachment; filename="test.txt"'); return res.end('test artifact'); }
    res.setHeader('Content-Type', 'text/html'); res.end(fixture.replaceAll('FRAME_PORT', frame.address().port));
  });
  web.listen(0, '127.0.0.1'); await once(web, 'listening');
  const runtimeDir = path.join(directory, 'runtime'); await fs.mkdir(runtimeDir);
  const token = 'browser-integration-pairing-token'; await fs.writeFile(path.join(runtimeDir, 'pairing-token'), token, { mode: 0o600 });
  const freePort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(String(port))); });
    srv.on('error', reject);
  });
  const port = await freePort();
  const brokerPort = await freePort();
  const brokerProc = spawn(process.execPath, ['src/broker.js'], {
    cwd: root,
    env: { ...process.env, BRAVE_DEBUGGER_PORT: port, BRAVE_DEBUGGER_BROKER_PORT: brokerPort, BRAVE_DEBUGGER_DATA_DIR: runtimeDir },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let brokerErrors = '';
  brokerProc.stderr.on('data', (data) => { brokerErrors += data; });
  t.after(() => { if (brokerProc.exitCode === null) brokerProc.kill('SIGTERM'); });
  await poll(() => {
    if (brokerProc.exitCode !== null) throw new Error(brokerErrors.slice(-2000));
    return brokerErrors.includes(`127.0.0.1:${brokerPort}`);
  });
  const extraClients = [];
  async function connect(name, env = {}) {
    const transport = new StdioClientTransport({ command: process.execPath, args: ['server.js'], cwd: root,
      env: { ...process.env, BRAVE_DEBUGGER_PORT: port, BRAVE_DEBUGGER_BROKER_PORT: brokerPort, BRAVE_DEBUGGER_DATA_DIR: runtimeDir, ...env }, stderr: 'pipe' });
    const connected = new Client({ name, version: '1.0.0' }, { capabilities: {} });
    await connected.connect(transport);
    return connected;
  }
  const client = await connect('browser-e2e-sdk-client');
  const extension = path.join(directory, 'extension'); await fs.cp(path.join(root, 'extension'), extension, { recursive: true });
  for (const file of ['manifest.json', 'service-worker.js']) {
    const filename = path.join(extension, file); await fs.writeFile(filename, (await fs.readFile(filename, 'utf8')).replaceAll('47651', port));
  }
  const binary = process.env.CHROMIUM_BINARY || '/usr/lib/chromium/chromium';
  const browser = spawn(binary, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--site-per-process',
    '--enable-unsafe-extension-debugging', '--remote-debugging-port=0', `--user-data-dir=${path.join(directory, 'profile')}`,
    ...(/^(chrome|msedge)$/.test(path.basename(binary)) ? [] : [`--disable-extensions-except=${extension}`]), `--load-extension=${extension}`, 'about:blank',
    // Its own home, so it cannot reach the native host (and pairing token) of a Glint installed on this machine.
  ], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HOME: directory, XDG_CONFIG_HOME: path.join(directory, 'config') } });
  let browserErrors = '';
  browser.stderr.on('data', (data) => { browserErrors += data; });
  let cdp;
  t.after(async () => {
    for (const item of [client, ...extraClients]) await item.close().catch(() => {});
    cdp?.socket.close();
    if (browser.exitCode === null) {
      const exited = once(browser, 'exit'); browser.kill('SIGTERM');
      await Promise.race([exited, sleep(3000)]);
      if (browser.exitCode === null) browser.kill('SIGKILL');
    }
    web.closeAllConnections(); frame.closeAllConnections(); web.close(); frame.close();
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const endpoint = await poll(() => {
    if (browser.exitCode !== null) throw new Error(browserErrors.slice(-2000));
    return browserErrors.match(/DevTools listening on (ws:\/\/[^\s]+)/)?.[1];
  });
  cdp = await CDP.connect(endpoint);
  const findWorker = async () => (await cdp.send('Target.getTargets')).targetInfos.find((target) => target.type === 'service_worker' && target.url.includes('moeakdbeadbeajkbhlgeaedheligngpe'));
  // Branded builds ignore --load-extension, so ask for it through the protocol.
  const worker = await poll(findWorker, 4000).catch(async () => { await cdp.send('Extensions.loadUnpacked', { path: extension }); return poll(findWorker); });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
  const { targetId: popupId } = await cdp.send('Target.createTarget', { url: 'chrome-extension://moeakdbeadbeajkbhlgeaedheligngpe/popup.html' });
  const { sessionId: popupSession } = await cdp.send('Target.attachToTarget', { targetId: popupId, flatten: true });
  await poll(async () => {
    const result = await cdp.send('Runtime.evaluate', { expression: 'typeof chrome.runtime?.sendMessage', returnByValue: true }, popupSession);
    return result.result?.value === 'function';
  });
  const pairing = await cdp.send('Runtime.evaluate', { expression: `chrome.runtime.sendMessage({type:'bridge-pair',token:${JSON.stringify(token)}})`, awaitPromise: true, returnByValue: true }, popupSession);
  if (pairing.exceptionDetails) throw new Error('Popup pairing failed: ' + pairing.exceptionDetails.text);
  const caller = (client) => async (name, args = {}, { allowError = false, signal, raw = false } = {}) => {
    if (process.env.AI_BROWSER_TEST_TRACE) console.error('MCP test:', name, args.action || args.condition || '');
    const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: 70000 });
    if (raw) return result;
    if (result.isError && !allowError) throw new Error(`${name}: ${JSON.stringify(result.content)}`);
    if (name === 'browser_screenshot') return result;
    if (result.structuredContent) return result.structuredContent;
    const content = result.content.find((item) => item.type === 'text')?.text;
    let parsed; try { parsed = JSON.parse(content); } catch { parsed = content; }
    return result.isError ? { ...parsed, isError: true } : parsed;
  };
  const call = caller(client);
  const addClient = async (name, env) => { const added = await connect(name, env); extraClients.push(added); return { client: added, call: caller(added) }; };
  try { await poll(async () => (await call('browser_status')).connected); }
  catch (error) {
    const diagnostic = await cdp.send('Runtime.evaluate', { expression: 'chrome.runtime.sendMessage({type:"bridge-status"})', awaitPromise: true, returnByValue: true }, popupSession);
    throw new Error(`${error.message}: ${JSON.stringify(diagnostic.result?.value)}`);
  }
  await cdp.send('Target.closeTarget', { targetId: popupId });
  await poll(async () => !(await cdp.send('Target.getTargets')).targetInfos.some((target) => target.targetId === popupId));
  await sleep(300); // the browser picks the next active tab asynchronously
  return { call, addClient, client, cdp, url: `http://127.0.0.1:${web.address().port}`, directory, runtimeDir, sessionId };
}
