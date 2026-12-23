import { formatNode, isActionable } from './snapshot.js';

const normal = (value) => String(value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const candidates = (nodes) => nodes.slice(0, 5).map((node) => `  ${formatNode(node)}`).join('\n');

const withRole = (nodes, wantedRole) => wantedRole ? nodes.filter((node) => normal(node.role) === wantedRole) : nodes;
export const sameName = (a, b) => normal(a) === normal(b);

// Every node with this role and accessible name. Exact names win over partial ones.
export function matchNodes(nodes, { role, name }) {
  const wantedRole = normal(role);
  const wantedName = normal(name);
  const byRole = withRole(nodes, wantedRole);
  let matches = byRole;
  if (wantedName) {
    matches = byRole.filter((node) => normal(node.name) === wantedName);
    if (!matches.length) matches = byRole.filter((node) => normal(node.name).includes(wantedName));
  }
  if (!wantedRole && matches.length > 1) {
    const actionable = matches.filter((node) => isActionable(node.role));
    if (actionable.length) matches = actionable;
  }
  return matches;
}

// Pick one node; an ambiguous target is an error listing uids, never a guess.
export function pickNode(nodes, { role, name, nth }) {
  const wantedRole = normal(role);
  const wantedName = normal(name);
  const byRole = withRole(nodes, wantedRole);
  const matches = matchNodes(nodes, { role, name });
  const label = [role, name ? JSON.stringify(name) : ''].filter(Boolean).join(' ');
  if (!matches.length) {
    const words = wantedName.split(' ').filter((word) => word.length > 2);
    const near = nodes.filter((node) => node.name && words.some((word) => normal(node.name).includes(word)));
    const hints = near.length ? near : wantedRole ? byRole : [];
    fail('ELEMENT_NOT_FOUND', `No element matches ${label}.${hints.length ? ` Closest:\n${candidates(hints)}` : ''}`);
  }
  if (nth !== undefined) return matches[nth - 1] || fail('ELEMENT_NOT_FOUND', `${label} has only ${matches.length} match(es).`);
  if (matches.length > 1) fail('AMBIGUOUS_TARGET', `${matches.length} elements match ${label}. Use a uid or nth (from 1):\n${candidates(matches)}`);
  return matches[0];
}
