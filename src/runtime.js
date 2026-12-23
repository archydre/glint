import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export function runtimeConfiguration() {
  const envDir = process.env.GLINT_DATA_DIR || process.env.BRAVE_DEBUGGER_DATA_DIR;
  const directory = envDir || path.join(os.homedir(), '.local/share/glint');
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const tokenPath = path.join(directory, 'pairing-token');
  const legacyTokenPath = path.join(os.homedir(), '.local/share/brave-debugger/pairing-token');

  let token;
  try {
    token = fs.readFileSync(tokenPath, 'utf8').trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (!envDir && fs.existsSync(legacyTokenPath)) {
      const legacyToken = fs.readFileSync(legacyTokenPath, 'utf8').trim();
      if (legacyToken.length >= 16) {
        try { fs.writeFileSync(tokenPath, legacyToken + '\n', { flag: 'wx', mode: 0o600 }); } catch {}
      }
    }
    if (!fs.existsSync(tokenPath)) {
      const generated = randomBytes(32).toString('hex');
      try { fs.writeFileSync(tokenPath, generated + '\n', { flag: 'wx', mode: 0o600 }); }
      catch (writeError) { if (writeError.code !== 'EEXIST') throw writeError; }
    }
    token = fs.readFileSync(tokenPath, 'utf8').trim();
  }
  if (token.length < 16) throw new Error('Invalid pairing-token file.');
  fs.chmodSync(tokenPath, 0o600);
  return { directory, tokenPath, token };
}
