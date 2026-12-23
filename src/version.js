import fs from 'node:fs';

export const VERSION = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

// Server, broker and extension update separately; an old one keeps running until it is restarted.
export function versionWarning({ server = VERSION, broker, extension }) {
  const stale = [];
  if (broker && broker !== server) stale.push(`broker is ${broker}: close every MCP client and stop the old src/broker.js process`);
  if (extension && extension !== server) stale.push(`extension is ${extension}: reload it on the browser's extensions page`);
  return stale.length ? `Glint ${server} is running with different parts (${stale.join('; ')}).` : null;
}
