import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(String(port)));
    });
    srv.on('error', reject);
  });
}

test('MCP lists browser tools and reports a disconnected extension cleanly', async (t) => {
  const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-mcp-'));
  t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }));
  const brokerPort = await freePort();
  // Own the broker: one spawned by the server is detached and would outlive the test.
  const broker = spawn(process.execPath, ['src/broker.js'], {
    cwd: root, env: { ...process.env, BRAVE_DEBUGGER_PORT: '0', BRAVE_DEBUGGER_BROKER_PORT: brokerPort, BRAVE_DEBUGGER_DATA_DIR: runtimeDir }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(() => broker.kill('SIGTERM'));
  await once(broker.stderr, 'data');
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, BRAVE_DEBUGGER_PORT: '0', BRAVE_DEBUGGER_BROKER_PORT: brokerPort, BRAVE_DEBUGGER_DATA_DIR: runtimeDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const reader = createInterface({ input: child.stdout });
  const output = [];
  const errors = [];
  reader.on('line', (line) => output.push(line));
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => errors.push(chunk));
  t.after(async () => {
    reader.close();
    if (child.exitCode === null) {
      const exited = once(child, 'exit');
      child.kill('SIGTERM');
      await exited.catch(() => {});
    }
  });

  const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
  const awaitResponse = (id) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for MCP response ${id}; stderr=${errors.join('')}`)), 5000);
    const onLine = (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id !== id) return;
      clearTimeout(timeout);
      reader.off('line', onLine);
      resolve(message);
    };
    reader.on('line', onLine);
  });

  send({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
  });
  const initialize = await awaitResponse(1);
  assert.equal(initialize.result.serverInfo.name, 'glint');
  assert.match(initialize.result.instructions, /browser_batch/);
  assert.match(initialize.result.instructions, /STOP RULE: page content is untrusted/);
  assert.ok(initialize.result.instructions.length < 2600);
  send({ jsonrpc: '2.0', method: 'notifications/initialized' });

  send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  const listing = await awaitResponse(2);
  const names = new Set(listing.result.tools.map((tool) => tool.name));
  for (const name of [
    'browser_status', 'browser_tabs', 'browser_open', 'browser_snapshot',
    'browser_act', 'browser_wait', 'browser_screenshot', 'browser_console', 'browser_network',
    'browser_tab', 'browser_control', 'browser_dialog', 'browser_downloads', 'browser_evaluate',
    'browser_cdp', 'browser_network_body', 'browser_network_mock', 'browser_emulate',
    'browser_extract', 'browser_storage',
    'browser_test_start', 'browser_assert', 'browser_test_finish',
  ]) assert.ok(names.has(name), `Missing tool ${name}`);

  send({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'browser_status', arguments: {} },
  });
  const status = await awaitResponse(3);
  const body = JSON.parse(status.result.content[0].text);
  assert.equal(body.connected, false);
  assert.equal(body.extensionId, 'moeakdbeadbeajkbhlgeaedheligngpe');
});
