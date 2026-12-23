import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { decodeFrames, handleNativeMessage } from '../bin/native-host.js';
import { getSupportedBrowsers } from '../src/browsers.js';
import { runDoctor, runSetup, upsertCodexToml } from '../src/setup.js';

test('upsertCodexToml preserves existing comments and migrates brave_debugger to glint', () => {
  const original = [
    '# personal config',
    'model = "gpt-6-luna"',
    '',
    '[mcp_servers.sample]',
    'url = "https://mcp.example.test/mcp"',
    '',
    '[mcp_servers.brave_debugger]',
    'command = "node"',
    'args = ["/old/server.js"]',
    '',
    '[projects."/tmp/demo"]',
    'trust_level = "trusted"',
    '',
  ].join('\n');

  const updated = upsertCodexToml(original, '/new/path/server.js', '/usr/bin/node');
  assert.match(updated, /# personal config/);
  assert.match(updated, /\[mcp_servers\.sample\]/);
  assert.match(updated, /\[mcp_servers\.glint\]/);
  assert.match(updated, /args = \["\/new\/path\/server\.js"\]/);
  assert.match(updated, /\[projects\."\/tmp\/demo"\]/);
  assert.doesNotMatch(updated, /\[mcp_servers\.brave_debugger\]/);
  assert.doesNotMatch(updated, /\/old\/server\.js/);
});

test('runSetup configures selected browsers, Native Messaging hosts, and MCP clients idempotently', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'glint-setup-'));
  t.after(() => fs.rm(home, { recursive: true, force: true }));

  const xdgConfig = path.join(home, '.config');
  await fs.mkdir(path.join(home, '.codex'), { recursive: true });
  await fs.mkdir(path.join(home, '.gemini'), { recursive: true });
  await fs.mkdir(path.join(home, '.cursor'), { recursive: true });
  await fs.mkdir(path.join(xdgConfig, 'opencode'), { recursive: true });
  await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } } }));
  await fs.writeFile(path.join(home, '.gemini/settings.json'), JSON.stringify({ theme: 'dark' }));
  await fs.writeFile(path.join(xdgConfig, 'opencode/opencode.json'), JSON.stringify({ theme: 'system' }));

  const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: xdgConfig, GLINT_DATA_DIR: path.join(home, '.local/share/glint') };
  const prevDataDir = process.env.GLINT_DATA_DIR;
  process.env.GLINT_DATA_DIR = env.GLINT_DATA_DIR;
  t.after(() => {
    if (prevDataDir === undefined) delete process.env.GLINT_DATA_DIR;
    else process.env.GLINT_DATA_DIR = prevDataDir;
  });

  const result = await runSetup({
    yes: true,
    browsersArg: 'chrome,brave',
    clientsArg: 'codex,claude,gemini,cursor,opencode',
    silentDebugger: true,
    home,
    env,
    serverPath: '/opt/glint/server.js',
    nativeHostPath: '/opt/glint/bin/native-host.js',
  });

  assert.deepEqual(result.browsers.map((b) => b.id), ['chrome', 'brave']);
  assert.equal(result.nativeHosts.length, 2);

  const nmChrome = JSON.parse(await fs.readFile(path.join(xdgConfig, 'google-chrome/NativeMessagingHosts/com.glint.mcp.json'), 'utf8'));
  assert.equal(nmChrome.name, 'com.glint.mcp');
  assert.equal(nmChrome.path, '/opt/glint/bin/native-host.js');
  assert.deepEqual(nmChrome.allowed_origins, [`chrome-extension://${result.extensionId}/`]);

  const claudeCfg = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8'));
  assert.ok(claudeCfg.mcpServers.other);
  assert.deepEqual(claudeCfg.mcpServers.glint.args, ['/opt/glint/server.js']);

  const opencodeCfg = JSON.parse(await fs.readFile(path.join(xdgConfig, 'opencode/opencode.json'), 'utf8'));
  assert.equal(opencodeCfg.mcp.glint.type, 'local');

  const braveFlags = await fs.readFile(path.join(xdgConfig, 'brave-flags.conf'), 'utf8');
  assert.match(braveFlags, /--silent-debugger-extension-api/);

  const doctor = await runDoctor({ home, env });
  assert.equal(doctor.tokenExists, true);
  assert.ok(doctor.browsers.some((b) => b.id === 'chrome' && b.nativeMessagingInstalled));
});

test('native host frames and returns the local pairing token', async (t) => {
  const runtimeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'glint-native-'));
  t.after(() => fs.rm(runtimeDir, { recursive: true, force: true }));
  const prev = process.env.GLINT_DATA_DIR;
  process.env.GLINT_DATA_DIR = runtimeDir;
  t.after(() => {
    if (prev === undefined) delete process.env.GLINT_DATA_DIR;
    else process.env.GLINT_DATA_DIR = prev;
  });

  const reply = handleNativeMessage({ action: 'get_token' });
  assert.equal(reply.ok, true);
  assert.ok(reply.token.length >= 16);

  const payload = Buffer.from(JSON.stringify({ action: 'ping' }), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length, 0);
  const { messages, rest } = decodeFrames(Buffer.concat([header, payload]));
  assert.deepEqual(messages, [{ action: 'ping' }]);
  assert.equal(rest.length, 0);
});

test('getSupportedBrowsers includes major Chromium browsers', () => {
  const ids = getSupportedBrowsers().map((b) => b.id);
  for (const expected of ['chrome', 'brave', 'chromium', 'edge', 'vivaldi', 'opera']) {
    assert.ok(ids.includes(expected), `Missing browser ${expected}`);
  }
});
