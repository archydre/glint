import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
const binary = process.env.CHROMIUM_BINARY || '/usr/lib/chromium/chromium';
if (!existsSync(binary)) {
  console.error('Chromium executable unavailable. Set CHROMIUM_BINARY to an absolute executable path.');
  process.exit(1);
}
const child = spawn(process.execPath, ['--test', 'test/browser.e2e.test.js', 'test/collaboration.e2e.test.js', 'test/find-record.e2e.test.js', 'test/feedback.e2e.test.js'], { stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 1));
