import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function which(name, env = process.env) {
  if (!name) return null;
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  try {
    const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env });
    return out.split(/\r?\n/).find(Boolean)?.trim() || null;
  } catch {
    return null;
  }
}

export function getSupportedBrowsers({ home = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const xdgConfig = env.XDG_CONFIG_HOME || path.join(home, '.config');

  const specs = [
    {
      id: 'chrome',
      name: 'Google Chrome',
      extensionsUrl: 'chrome://extensions',
      binaries: {
        linux: ['google-chrome', 'google-chrome-stable', 'chrome'],
        darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
        win32: [path.join(localAppData, 'Google/Chrome/Application/chrome.exe'), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
      },
      nativeMessagingDirs: {
        linux: [path.join(xdgConfig, 'google-chrome/NativeMessagingHosts')],
        darwin: [path.join(home, 'Library/Application Support/Google/Chrome/NativeMessagingHosts')],
        win32: [path.join(localAppData, 'Google/Chrome/User Data/NativeMessagingHosts')],
      },
      profileDirs: {
        linux: [path.join(xdgConfig, 'google-chrome')],
        darwin: [path.join(home, 'Library/Application Support/Google/Chrome')],
        win32: [path.join(localAppData, 'Google/Chrome/User Data')],
      },
      flagsConf: { linux: path.join(xdgConfig, 'chrome-flags.conf') },
    },
    {
      id: 'brave',
      name: 'Brave Browser',
      extensionsUrl: 'brave://extensions',
      binaries: {
        linux: ['brave', 'brave-browser', 'brave-browser-stable'],
        darwin: ['/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'],
        win32: [path.join(localAppData, 'BraveSoftware/Brave-Browser/Application/brave.exe'), 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'],
      },
      nativeMessagingDirs: {
        linux: [path.join(xdgConfig, 'BraveSoftware/Brave-Browser/NativeMessagingHosts')],
        darwin: [path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser/NativeMessagingHosts')],
        win32: [path.join(localAppData, 'BraveSoftware/Brave-Browser/User Data/NativeMessagingHosts')],
      },
      profileDirs: {
        linux: [path.join(xdgConfig, 'BraveSoftware/Brave-Browser')],
        darwin: [path.join(home, 'Library/Application Support/BraveSoftware/Brave-Browser')],
        win32: [path.join(localAppData, 'BraveSoftware/Brave-Browser/User Data')],
      },
      flagsConf: { linux: path.join(xdgConfig, 'brave-flags.conf') },
    },
    {
      id: 'chromium',
      name: 'Chromium',
      extensionsUrl: 'chrome://extensions',
      binaries: {
        linux: ['chromium', 'chromium-browser', '/usr/lib/chromium/chromium'],
        darwin: ['/Applications/Chromium.app/Contents/MacOS/Chromium'],
        win32: [path.join(localAppData, 'Chromium/Application/chrome.exe')],
      },
      nativeMessagingDirs: {
        linux: [path.join(xdgConfig, 'chromium/NativeMessagingHosts')],
        darwin: [path.join(home, 'Library/Application Support/Chromium/NativeMessagingHosts')],
        win32: [path.join(localAppData, 'Chromium/User Data/NativeMessagingHosts')],
      },
      profileDirs: {
        linux: [path.join(xdgConfig, 'chromium')],
        darwin: [path.join(home, 'Library/Application Support/Chromium')],
        win32: [path.join(localAppData, 'Chromium/User Data')],
      },
      flagsConf: { linux: path.join(xdgConfig, 'chromium-flags.conf') },
    },
    {
      id: 'edge',
      name: 'Microsoft Edge',
      extensionsUrl: 'edge://extensions',
      binaries: {
        linux: ['microsoft-edge', 'microsoft-edge-stable'],
        darwin: ['/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
        win32: ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'],
      },
      nativeMessagingDirs: {
        linux: [path.join(xdgConfig, 'microsoft-edge/NativeMessagingHosts')],
        darwin: [path.join(home, 'Library/Application Support/Microsoft Edge/NativeMessagingHosts')],
        win32: [path.join(localAppData, 'Microsoft/Edge/User Data/NativeMessagingHosts')],
      },
      profileDirs: {
        linux: [path.join(xdgConfig, 'microsoft-edge')],
        darwin: [path.join(home, 'Library/Application Support/Microsoft Edge')],
        win32: [path.join(localAppData, 'Microsoft/Edge/User Data')],
      },
      flagsConf: { linux: path.join(xdgConfig, 'microsoft-edge-flags.conf') },
    },
    {
      id: 'vivaldi',
      name: 'Vivaldi',
      extensionsUrl: 'vivaldi://extensions',
      binaries: {
        linux: ['vivaldi', 'vivaldi-stable'],
        darwin: ['/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
        win32: [path.join(localAppData, 'Vivaldi/Application/vivaldi.exe')],
      },
      nativeMessagingDirs: {
        linux: [path.join(xdgConfig, 'vivaldi/NativeMessagingHosts')],
        darwin: [path.join(home, 'Library/Application Support/Vivaldi/NativeMessagingHosts')],
        win32: [path.join(localAppData, 'Vivaldi/User Data/NativeMessagingHosts')],
      },
      profileDirs: {
        linux: [path.join(xdgConfig, 'vivaldi')],
        darwin: [path.join(home, 'Library/Application Support/Vivaldi')],
        win32: [path.join(localAppData, 'Vivaldi/User Data')],
      },
      flagsConf: { linux: path.join(xdgConfig, 'vivaldi-flags.conf') },
    },
    {
      id: 'opera',
      name: 'Opera',
      extensionsUrl: 'opera://extensions',
      binaries: {
        linux: ['opera'],
        darwin: ['/Applications/Opera.app/Contents/MacOS/Opera'],
        win32: [path.join(localAppData, 'Programs/Opera/opera.exe')],
      },
      nativeMessagingDirs: {
        linux: [path.join(xdgConfig, 'opera/NativeMessagingHosts')],
        darwin: [path.join(home, 'Library/Application Support/com.operasoftware.Opera/NativeMessagingHosts')],
        win32: [path.join(localAppData, 'Opera Software/Opera Stable/NativeMessagingHosts')],
      },
      profileDirs: {
        linux: [path.join(xdgConfig, 'opera')],
        darwin: [path.join(home, 'Library/Application Support/com.operasoftware.Opera')],
        win32: [path.join(localAppData, 'Opera Software/Opera Stable')],
      },
      flagsConf: {},
    },
  ];

  return specs.map((spec) => {
    const binCandidates = spec.binaries[platform] || spec.binaries.linux || [];
    let binaryPath = null;
    for (const candidate of binCandidates) {
      if (path.isAbsolute(candidate)) {
        if (fs.existsSync(candidate)) { binaryPath = candidate; break; }
      } else {
        const found = which(candidate, env);
        if (found) { binaryPath = found; break; }
      }
    }
    const profileCandidates = spec.profileDirs[platform] || [];
    const profileDir = profileCandidates.find((dir) => fs.existsSync(dir)) || profileCandidates[0] || null;
    const profileExists = Boolean(
      profileDir && (fs.existsSync(path.join(profileDir, 'Local State')) || fs.existsSync(path.join(profileDir, 'Default')))
    );
    const nmDirs = spec.nativeMessagingDirs[platform] || [];
    const flagsConf = spec.flagsConf?.[platform] || null;
    return {
      id: spec.id,
      name: spec.name,
      extensionsUrl: spec.extensionsUrl,
      binaryPath,
      profileDir,
      profileExists,
      installed: Boolean(binaryPath || profileExists),
      nativeMessagingDirs: nmDirs,
      flagsConf,
    };
  });
}
