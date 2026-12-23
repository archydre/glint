#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchBrowser, runDoctor, runSetup } from '../src/setup.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function printHelp() {
  console.log(`glint (glint-mcp) — Browser-agnostic multi-agent MCP automation & live debugger

Uso:
  glint setup [opções]   Configura browsers (Native Messaging) e clientes MCP em 1 comando
  glint launch [opções]  Abre o browser escolhido com a extensão já carregada (--load-extension)
  glint doctor [--json]  Diagnostica token, Native Messaging, browsers, clientes e portas
  glint serve            Inicia o servidor MCP stdio (mesmo que node server.js)

Opções de setup:
  --yes, -y              Aceita seleção padrão (todos browsers/clientes detectados)
  --browsers <lista|all> Ex.: chrome,brave,chromium,edge,vivaldi,opera
  --clients <lista|all>  Ex.: codex,claude,agy,gemini,cursor,opencode,vscode
  --silent-debugger      Adiciona --silent-debugger-extension-api em *-flags.conf (Linux)
  --dry-run              Simula alterações sem gravar arquivos

Opções de launch:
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
    console.log(`\n✔ Setup ${result.dryRun ? '(dry-run) ' : ''}concluído!`);
    console.log(`  Extension ID:   ${result.extensionId}`);
    console.log(`  Extension Path: ${result.extensionPath}`);
    console.log(`  Native Hosts:   ${result.nativeHosts.length} instalados (${result.browsers.map((b) => b.name).join(', ')})`);
    for (const c of result.clients) {
      console.log(`  Cliente ${c.id}: ${c.status === 'configured' ? `✔ ${c.target}` : `✖ ${c.error}`}`);
    }
    if (result.flags.length) {
      console.log(`  Flags silent:   ${result.flags.map((f) => f.path).join(', ')}`);
    }
    console.log('\nPróximo passo único no browser (se ainda não carregou a extensão):');
    for (const b of result.browsers) {
      console.log(`  • ${b.name}: abra ${b.extensionsUrl}, ative Modo do Desenvolvedor e carregue:\n    ${result.extensionPath}`);
    }
    console.log('  (O pareamento local será automático via Native Messaging! Ou rode: glint launch)\n');
  }
} else if (command === 'doctor') {
  const report = await runDoctor();
  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('=== Glint MCP Doctor ===');
    console.log(`Node.js: ${report.nodeVersion} (${report.nodeSupported ? 'OK' : 'Requer >= 22'})`);
    console.log(`Token:   ${report.tokenExists ? '✔ presente' : '✖ ausente'} (${report.tokenPath})`);
    console.log(`Bridge:  ${report.bridgeListening ? '✔ ativo (47651)' : '• inativo (sobe sob demanda)'}`);
    console.log(`Broker:  ${report.brokerListening ? '✔ ativo (47652)' : '• inativo (sobe sob demanda)'}`);
    console.log(`Versão:  ${report.version}${report.versionWarning ? ` | ✖ ${report.versionWarning}` : report.versions ? ' (servidor, broker e extensão iguais)' : ''}`);
    console.log('\nNavegadores:');
    for (const b of report.browsers) {
      console.log(`  - ${b.name}: ${b.installed ? 'detectado' : 'não encontrado'} | NativeHost: ${b.nativeMessagingInstalled ? '✔' : '✖'}`);
    }
    console.log('\nClientes MCP:');
    for (const c of report.clients) {
      console.log(`  - ${c.name}: ${c.detected ? 'detectado' : 'ausente'} | Configurado: ${c.configured ? '✔' : '✖'}`);
    }
  }
} else if (command === 'launch') {
  const launched = launchBrowser({ browserId: flags.browser });
  console.log(`Iniciado ${launched.browser} (${launched.binaryPath}) com extensão em ${launched.extensionDir}`);
} else {
  console.error(`Comando desconhecido: ${command}`);
  printHelp();
  process.exit(1);
}
