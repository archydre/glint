#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser, runDoctor, runSetup } from '../src/setup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function printHelp() {
  console.log(`glint (glint-mcp) — Browser-agnostic multi-agent MCP automation & live debugger

Usage:
  glint setup [options]  Configure browsers (Native Messaging) and MCP clients in 1 command
  glint launch [options] Open the chosen browser with the extension loaded (--load-extension)
  glint doctor [--json]  Check token, Native Messaging, browsers, clients and ports
  glint serve            Start the stdio MCP server (same as node server.js)

Setup options:
  --yes, -y              Accept the default selection (all detected browsers/clients)
  --browsers <list|all>  E.g. chrome,brave,chromium,edge,vivaldi,opera
  --clients <list|all>   E.g. codex,claude,agy,gemini,cursor,opencode,vscode
  --silent-debugger      Add --silent-debugger-extension-api to *-flags.conf (Linux)
  --dry-run              Simulate changes without writing files

Launch options:
  --browser <id>         chrome | brave | chromium | edge | vivaldi | opera
`);
}

function parseFlags(args) {
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--yes' || arg === '-y') flags.yes = true;
    else if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--silent-debugger') flags.silentDebugger = true;
    else if (arg === '--json') flags.json = true;
    else if (arg === '--browsers' && args[i + 1]) flags.browsers = args[++i];
    else if (arg === '--clients' && args[i + 1]) flags.clients = args[++i];
    else if (arg === '--browser' && args[i + 1]) flags.browser = args[++i];
    else if (arg === '--help' || arg === '-h') flags.help = true;
  }
  return flags;
}

const [command = 'help', ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

if (flags.help || command === 'help' || command === '--help' || command === '-h') {
  printHelp();
  process.exit(0);
}

if (command === 'serve') {
  await import(pathToFileURL(path.join(ROOT, 'server.js')).href);
} else if (command === 'setup') {
  const result = await runSetup({
    yes: flags.yes,
    dryRun: flags.dryRun,
    browsersArg: flags.browsers,
    clientsArg: flags.clients,
    silentDebugger: flags.silentDebugger,
  });
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`\n✔ Setup ${result.dryRun ? '(dry-run) ' : ''}complete!`);
    console.log(`  Extension ID:   ${result.extensionId}`);
    console.log(`  Extension Path: ${result.extensionPath}`);
    console.log(`  Native Hosts:   ${result.nativeHosts.length} installed (${result.browsers.map((b) => b.name).join(', ')})`);
    for (const c of result.clients) {
      console.log(`  Client ${c.id}: ${c.status === 'configured' ? `✔ ${c.target}` : `✖ ${c.error}`}`);
    }
    if (result.flags.length) {
      console.log(`  Flags silent:   ${result.flags.map((f) => f.path).join(', ')}`);
    }
    console.log('\nOne last step in the browser (if the extension is not loaded yet):');
    for (const b of result.browsers) {
      console.log(`  • ${b.name}: open ${b.extensionsUrl}, enable Developer mode and load:\n    ${result.extensionPath}`);
    }
    console.log('  (Local pairing is automatic via Native Messaging. Or run: glint launch)\n');
  }
} else if (command === 'doctor') {
  const report = await runDoctor();
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('=== Glint MCP Doctor ===');
    console.log(`Node.js: ${report.nodeVersion} (${report.nodeSupported ? 'OK' : 'Requires >= 22'})`);
    console.log(`Token:   ${report.tokenExists ? '✔ present' : '✖ missing'} (${report.tokenPath})`);
    console.log(`Bridge:  ${report.bridgeListening ? '✔ active (47651)' : '• inactive (starts on demand)'}`);
    console.log(`Broker:  ${report.brokerListening ? '✔ active (47652)' : '• inactive (starts on demand)'}`);
    console.log(`Version: ${report.version}${report.versionWarning ? ` | ✖ ${report.versionWarning}` : report.versions ? ' (server, broker and extension match)' : ''}`);
    console.log('\nBrowsers:');
    for (const b of report.browsers) {
      console.log(`  - ${b.name}: ${b.installed ? 'detected' : 'not found'} | NativeHost: ${b.nativeMessagingInstalled ? '✔' : '✖'}`);
    }
    console.log('\nMCP clients:');
    for (const c of report.clients) {
      console.log(`  - ${c.name}: ${c.detected ? 'detected' : 'missing'} | Configured: ${c.configured ? '✔' : '✖'}`);
    }
  }
} else if (command === 'launch') {
  const launched = launchBrowser({ browserId: flags.browser });
  console.log(`Started ${launched.browser} (${launched.binaryPath}) with the extension from ${launched.extensionDir}`);
} else {
  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exit(1);
}
