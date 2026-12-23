import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { extensionIdFromPublicKey } from './bridge.js';
import { getSupportedBrowsers } from './browsers.js';
import { runtimeConfiguration } from './runtime.js';
import { probeBroker } from './bridge-client.js';
import { VERSION, versionWarning } from './version.js';

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = path.join(PACKAGE_ROOT, 'extension/manifest.json');
const SERVER_PATH = path.join(PACKAGE_ROOT, 'server.js');
const NATIVE_HOST_PATH = path.join(PACKAGE_ROOT, 'bin/native-host.js');
const NATIVE_HOST_NAME = 'com.glint.mcp';

function readJsonSafe(filePath, fallback = {}) {
  if (!fs.existsSync(filePath)) return { ...fallback };
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) return { ...fallback };
  return JSON.parse(raw);
}

function writeJsonAtomic(filePath, data, mode = 0o644) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode });
  fs.renameSync(tmp, filePath);
}

function removeTomlSection(lines, sectionHeader) {
  const regex = new RegExp(`^\\s*\\[${sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\s*$`);
  const start = lines.findIndex((line) => regex.test(line));
  if (start === -1) return lines;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) { end = i; break; }
  }
  const before = lines.slice(0, start);
  while (before.length && before[before.length - 1] === '') before.pop();
  return [...before, ...(before.length && end < lines.length ? [''] : []), ...lines.slice(end)];
}

export function upsertCodexToml(existingText, serverPath, nodeBin = process.execPath) {
  const sectionBody = [
    '[mcp_servers.glint]',
    `command = ${JSON.stringify(nodeBin)}`,
    `args = [${JSON.stringify(serverPath)}]`,
  ].join('\n');

  let lines = existingText ? existingText.split(/\r?\n/) : [];
  lines = removeTomlSection(lines, 'mcp_servers.brave_debugger');

  const start = lines.findIndex((line) => /^\s*\[mcp_servers\.glint\]\s*$/.test(line));
  if (start === -1) {
    const trimmed = lines.join('\n').replace(/\s+$/, '');
    return (trimmed ? trimmed + '\n\n' : '') + sectionBody + '\n';
  }
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) { end = i; break; }
  }
  const updated = [...lines.slice(0, start), ...sectionBody.split('\n'), ...lines.slice(end)];
  return updated.join('\n').replace(/\s+$/, '') + '\n';
}

export function getSupportedClients({ home = os.homedir(), env = process.env, serverPath = SERVER_PATH, nodeBin = process.execPath } = {}) {
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');
  const patchJsonKey = (filePath, containerKey, entry) => {
    const data = readJsonSafe(filePath, {});
    if (!data[containerKey] || typeof data[containerKey] !== 'object') data[containerKey] = {};
    delete data[containerKey].brave_debugger;
    data[containerKey].glint = entry;
    writeJsonAtomic(filePath, data);
  };
  const hasBinary = (bin) => {
    try {
      execFileSync(process.platform === 'win32' ? 'where' : 'which', [bin], { stdio: 'ignore', env });
      return true;
    } catch { return false; }
  };

  return [
    {
      id: 'codex',
      name: 'OpenAI Codex CLI',
      configPath: path.join(home, '.codex/config.toml'),
      detected: () => fs.existsSync(path.join(home, '.codex')) || hasBinary('codex'),
      configured: () => fs.existsSync(path.join(home, '.codex/config.toml')) && /^\s*\[mcp_servers\.glint\]/m.test(fs.readFileSync(path.join(home, '.codex/config.toml'), 'utf8')),
      apply: () => {
        const file = path.join(home, '.codex/config.toml');
        const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, upsertCodexToml(current, serverPath, nodeBin));
        return file;
      },
    },
    {
      id: 'claude',
      name: 'Claude Code',
      configPath: path.join(home, '.claude.json'),
      detected: () => fs.existsSync(path.join(home, '.claude')) || fs.existsSync(path.join(home, '.claude.json')) || hasBinary('claude'),
      configured: () => Boolean(readJsonSafe(path.join(home, '.claude.json')).mcpServers?.glint),
      apply: () => {
        const file = path.join(home, '.claude.json');
        patchJsonKey(file, 'mcpServers', { command: nodeBin, args: [serverPath] });
        return file;
      },
    },
    {
      id: 'agy',
      name: 'Antigravity CLI (agy)',
      configPath: path.join(home, '.gemini/antigravity-cli/mcp'),
      detected: () => fs.existsSync(path.join(home, '.gemini/antigravity-cli')) || hasBinary('agy'),
      configured: () => {
        if (fs.existsSync(path.join(home, '.gemini/antigravity-cli/mcp/glint'))) return true;
        if (hasBinary('agy')) {
          try {
            const out = execFileSync('agy', ['mcp', 'list'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env });
            return /^\s*glint\b/m.test(out);
          } catch {}
        }
        return false;
      },
      apply: () => {
        if (hasBinary('agy')) {
          try { execFileSync('agy', ['mcp', 'remove', 'brave_debugger'], { stdio: 'ignore', env }); } catch {}
          execFileSync('agy', ['mcp', 'add', 'glint', nodeBin, serverPath], { stdio: 'ignore', env });
          return 'agy mcp add glint';
        }
        const file = path.join(home, '.gemini/settings.json');
        patchJsonKey(file, 'mcpServers', { command: nodeBin, args: [serverPath] });
        return file;
      },
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      configPath: path.join(home, '.gemini/settings.json'),
      detected: () => fs.existsSync(path.join(home, '.gemini/settings.json')) || hasBinary('gemini'),
      configured: () => Boolean(readJsonSafe(path.join(home, '.gemini/settings.json')).mcpServers?.glint),
      apply: () => {
        const file = path.join(home, '.gemini/settings.json');
        patchJsonKey(file, 'mcpServers', { command: nodeBin, args: [serverPath] });
        return file;
      },
    },
    {
      id: 'cursor',
      name: 'Cursor',
      configPath: path.join(home, '.cursor/mcp.json'),
      detected: () => fs.existsSync(path.join(home, '.cursor')) || hasBinary('cursor'),
      configured: () => Boolean(readJsonSafe(path.join(home, '.cursor/mcp.json')).mcpServers?.glint),
      apply: () => {
        const file = path.join(home, '.cursor/mcp.json');
        patchJsonKey(file, 'mcpServers', { command: nodeBin, args: [serverPath] });
        return file;
      },
    },
    {
      id: 'opencode',
      name: 'OpenCode',
      configPath: path.join(xdgConfig, 'opencode/opencode.json'),
      detected: () => fs.existsSync(path.join(xdgConfig, 'opencode')) || hasBinary('opencode'),
      configured: () => Boolean(readJsonSafe(path.join(xdgConfig, 'opencode/opencode.json')).mcp?.glint),
      apply: () => {
        const file = path.join(xdgConfig, 'opencode/opencode.json');
        patchJsonKey(file, 'mcp', { type: 'local', command: [nodeBin, serverPath], enabled: true });
        return file;
      },
    },
    {
      id: 'vscode',
      name: 'VS Code',
      configPath: path.join(xdgConfig, 'Code/User/mcp.json'),
      detected: () => fs.existsSync(path.join(xdgConfig, 'Code/User')) || hasBinary('code'),
      configured: () => Boolean(readJsonSafe(path.join(xdgConfig, 'Code/User/mcp.json')).servers?.glint),
      apply: () => {
        const file = path.join(xdgConfig, 'Code/User/mcp.json');
        patchJsonKey(file, 'servers', { type: 'stdio', command: nodeBin, args: [serverPath] });
        return file;
      },
    },
  ];
}

export function installNativeMessagingHost(browsers, { extensionId, nativeHostPath = NATIVE_HOST_PATH, dryRun = false } = {}) {
  const manifest = {
    name: NATIVE_HOST_NAME,
    description: 'Glint MCP local pairing token provider',
    path: nativeHostPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${extensionId}/`],
  };
  const installedPaths = [];
  if (!dryRun) {
    try { fs.chmodSync(nativeHostPath, 0o755); } catch {}
  }
  for (const browser of browsers) {
    for (const dir of browser.nativeMessagingDirs) {
      const target = path.join(dir, `${NATIVE_HOST_NAME}.json`);
      if (!dryRun) writeJsonAtomic(target, manifest);
      installedPaths.push({ browser: browser.id, path: target });
    }
  }
  return installedPaths;
}

export function applySilentDebuggerFlag(browsers, { dryRun = false } = {}) {
  const modified = [];
  for (const browser of browsers) {
    if (!browser.flagsConf) continue;
    const current = fs.existsSync(browser.flagsConf) ? fs.readFileSync(browser.flagsConf, 'utf8') : '';
    if (current.includes('--silent-debugger-extension-api')) continue;
    if (!dryRun) {
      fs.mkdirSync(path.dirname(browser.flagsConf), { recursive: true });
      const next = (current.replace(/\s+$/, '') ? current.replace(/\s+$/, '') + '\n' : '') + '--silent-debugger-extension-api\n';
      fs.writeFileSync(browser.flagsConf, next);
    }
    modified.push({ browser: browser.id, path: browser.flagsConf });
  }
  return modified;
}

function parseSelectionList(input, items) {
  const clean = input.trim().toLowerCase();
  if (!clean || clean === 'all' || clean === 'todos' || clean === 'a') {
    const installed = items.filter((item) => item.installed || item.detected?.());
    return installed.length ? installed : [items[0]];
  }
  const indices = clean.split(/[\s,;]+/).filter(Boolean);
  const selected = [];
  for (const token of indices) {
    const num = Number.parseInt(token, 10);
    if (Number.isInteger(num) && num >= 1 && num <= items.length) {
      selected.push(items[num - 1]);
      continue;
    }
    const byId = items.find((item) => item.id === token);
    if (byId) selected.push(byId);
  }
  return [...new Map(selected.map((item) => [item.id, item])).values()];
}

export async function runSetup({
  yes = false,
  dryRun = false,
  browsersArg = null,
  clientsArg = null,
  silentDebugger = false,
  home = os.homedir(),
  env = process.env,
  serverPath = SERVER_PATH,
  nativeHostPath = NATIVE_HOST_PATH,
} = {}) {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const extensionId = extensionIdFromPublicKey(manifest.key);
  const allBrowsers = getSupportedBrowsers({ home, platform: process.platform, env });
  const allClients = getSupportedClients({ home, env, serverPath });

  let selectedBrowsers;
  let selectedClients;
  let enableSilentFlag = silentDebugger;

  const interactive = !yes && !browsersArg && !clientsArg && process.stdin.isTTY && process.stdout.isTTY;
  if (interactive) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      console.log('\n=== Glint MCP — Setup ===\n');
      console.log('Navegadores compatíveis (Chromium-based):');
      allBrowsers.forEach((b, idx) => {
        const badge = b.installed ? ' [detectado]' : '';
        console.log(`  ${idx + 1}. ${b.name}${badge}`);
      });
      const bAns = await rl.question('\nEscolha os navegadores (números separados por vírgula ou Enter para todos detectados): ');
      selectedBrowsers = parseSelectionList(bAns, allBrowsers);

      console.log('\nAgentes / Clientes MCP disponíveis:');
      allClients.forEach((c, idx) => {
        const badge = c.detected() ? ' [detectado]' : '';
        console.log(`  ${idx + 1}. ${c.name}${badge}`);
      });
      const cAns = await rl.question('\nEscolha os clientes (números separados por vírgula ou Enter para todos detectados): ');
      selectedClients = parseSelectionList(cAns, allClients);

      if (!silentDebugger && process.platform === 'linux') {
        const fAns = await rl.question('\nAdicionar --silent-debugger-extension-api nas flags dos navegadores Linux (oculta barra de depuração)? [Y/n]: ');
        enableSilentFlag = !['n', 'no', 'nao', 'não'].includes(fAns.trim().toLowerCase());
      }
    } finally {
      rl.close();
    }
  } else {
    selectedBrowsers = browsersArg ? parseSelectionList(browsersArg, allBrowsers) : allBrowsers.filter((b) => b.installed);
    if (!selectedBrowsers.length) selectedBrowsers = [allBrowsers[0]];
    selectedClients = clientsArg ? parseSelectionList(clientsArg, allClients) : allClients.filter((c) => c.detected());
  }

  const runtime = dryRun
    ? { directory: path.join(home, '.local/share/glint'), tokenPath: path.join(home, '.local/share/glint/pairing-token') }
    : runtimeConfiguration();

  const nativeHosts = installNativeMessagingHost(selectedBrowsers, { extensionId, nativeHostPath, dryRun });
  const clientResults = [];
  for (const client of selectedClients) {
    try {
      const target = dryRun ? client.configPath : client.apply();
      clientResults.push({ id: client.id, name: client.name, status: 'configured', target });
    } catch (error) {
      clientResults.push({ id: client.id, name: client.name, status: 'error', error: error.message });
    }
  }
  const flagResults = enableSilentFlag ? applySilentDebuggerFlag(selectedBrowsers, { dryRun }) : [];

  const configPath = path.join(runtime.directory, 'config.json');
  if (!dryRun) {
    writeJsonAtomic(configPath, {
      preferredBrowser: selectedBrowsers[0]?.id || 'chrome',
      selectedBrowsers: selectedBrowsers.map((b) => b.id),
      extensionId,
      updatedAt: new Date().toISOString(),
    });
  }

  return {
    dryRun,
    extensionId,
    extensionPath: path.join(PACKAGE_ROOT, 'extension'),
    pairingTokenPath: runtime.tokenPath,
    browsers: selectedBrowsers.map((b) => ({ id: b.id, name: b.name, extensionsUrl: b.extensionsUrl, installed: b.installed })),
    nativeHosts,
    clients: clientResults,
    flags: flagResults,
  };
}

function checkPortOpen(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const done = (open) => { socket.destroy(); resolve(open); };
    socket.setTimeout(400);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function runDoctor({ home = os.homedir(), env = process.env } = {}) {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
  const extensionId = extensionIdFromPublicKey(manifest.key);
  const runtimeDir = env.GLINT_DATA_DIR || env.BRAVE_DEBUGGER_DATA_DIR || path.join(home, '.local/share/glint');
  const tokenPath = path.join(runtimeDir, 'pairing-token');
  const tokenExists = fs.existsSync(tokenPath);
  const browsers = getSupportedBrowsers({ home, platform: process.platform, env }).map((b) => ({
    id: b.id,
    name: b.name,
    installed: b.installed,
    binaryPath: b.binaryPath,
    nativeMessagingInstalled: b.nativeMessagingDirs.some((dir) => fs.existsSync(path.join(dir, `${NATIVE_HOST_NAME}.json`))),
  }));
  const clients = getSupportedClients({ home, env }).map((c) => ({
    id: c.id,
    name: c.name,
    detected: c.detected(),
    configured: c.configured(),
    configPath: c.configPath,
  }));

  const bridgePort = Number(env.GLINT_PORT || env.BRAVE_DEBUGGER_PORT || 47651);
  const brokerPort = Number(env.GLINT_BROKER_PORT || env.BRAVE_DEBUGGER_BROKER_PORT || 47652);

  const brokerListening = await checkPortOpen(brokerPort);
  let versions = null;
  if (brokerListening && tokenExists) {
    try { versions = await probeBroker(fs.readFileSync(tokenPath, 'utf8').trim()); } catch {}
  }

  return {
    version: VERSION,
    versions,
    versionWarning: versions ? versionWarning(versions) : null,
    nodeVersion: process.version,
    nodeSupported: Number.parseInt(process.versions.node.split('.')[0], 10) >= 22,
    extensionId,
    extensionPath: path.join(PACKAGE_ROOT, 'extension'),
    tokenExists,
    tokenPath,
    bridgeListening: await checkPortOpen(bridgePort),
    brokerListening,
    browsers,
    clients,
  };
}

export function launchBrowser({ browserId = null, silentDebugger = true, home = os.homedir(), env = process.env } = {}) {
  const runtimeDir = env.GLINT_DATA_DIR || env.BRAVE_DEBUGGER_DATA_DIR || path.join(home, '.local/share/glint');
  const savedConfig = readJsonSafe(path.join(runtimeDir, 'config.json'), {});
  const targetId = browserId || savedConfig.preferredBrowser;
  const browsers = getSupportedBrowsers({ home, platform: process.platform, env });
  const chosen = (targetId ? browsers.find((b) => b.id === targetId && b.binaryPath) : null)
    || browsers.find((b) => b.binaryPath);
  if (!chosen) {
    throw new Error('Nenhum navegador Chromium compatível com executável encontrado no PATH.');
  }
  const extensionDir = path.join(PACKAGE_ROOT, 'extension');
  const args = [`--load-extension=${extensionDir}`];
  if (silentDebugger) args.push('--silent-debugger-extension-api');
  const child = spawn(chosen.binaryPath, args, { detached: true, stdio: 'ignore' });
  child.unref();
  return { browser: chosen.name, binaryPath: chosen.binaryPath, extensionDir };
}
