// Accessibility snapshots: compact tree text, stable uids and short frame aliases.
import { iconWords, rank } from './find.js';

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'searchbox', 'checkbox', 'combobox', 'radio',
  'slider', 'spinbutton', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'tab', 'switch', 'option', 'heading', 'treeitem',
]);
const NOISE_ROLES = new Set(['InlineTextBox', 'LineBreak', 'none', 'presentation']);
const WRAPPER_ROLES = new Set(['generic', 'paragraph', 'LayoutTable', 'LayoutTableRow', 'LayoutTableCell', 'Section', 'div', 'group', 'list', 'listitem', 'row', 'rowgroup', 'LabelText']);
const CHECKABLE_ROLES = new Set(['checkbox', 'radio', 'switch', 'menuitemcheckbox', 'menuitemradio']);
const GEOMETRY_ROLES = /button|link|textbox|checkbox|combobox|radio|slider|spinbutton|menuitem|tab|switch/;
const SENSITIVE_NAME = /password|passwd|senha|secret|token|credential/i;
const MAX_NAME = 300;

export const isActionable = (role) => INTERACTIVE_ROLES.has(role) && role !== 'heading';
const oneLine = (value) => {
  const clean = String(value ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > MAX_NAME ? `${clean.slice(0, MAX_NAME)}…` : clean;
};

// Keep only states that change what a model would do next.
export function relevantStates(role, properties) {
  const states = {};
  for (const key of ['disabled', 'focused', 'required', 'readonly', 'selected', 'modal', 'busy']) if (properties[key] === true) states[key] = true;
  if (typeof properties.expanded === 'boolean') states.expanded = properties.expanded;
  if (properties.checked !== undefined && (CHECKABLE_ROLES.has(role) || String(properties.checked) !== 'false')) states.checked = String(properties.checked) === 'true' ? true : properties.checked === 'mixed' ? 'mixed' : false;
  if (properties.pressed !== undefined) states.pressed = properties.pressed === true || properties.pressed === 'true';
  if (properties.invalid && properties.invalid !== 'false') states.invalid = true;
  if (role === 'heading' && properties.level) states.level = properties.level;
  return states;
}

export function formatNode(node, { uid = true } = {}) {
  const states = Object.entries(node.states || {}).map(([key, value]) => value === true ? key : `${key}=${value}`).join(' ');
  return [node.role, node.name ? JSON.stringify(node.name) : '', uid ? `[${node.uid}]` : '',
    node.value !== undefined ? `value=${JSON.stringify(node.value)}` : '', states].filter(Boolean).join(' ');
}

// The same DOM node keeps its uid across snapshots. Numbers are never reused, so an expired uid cannot hit another element.
export function createReferences({ uidEpoch = async () => 0 } = {}) {
  const tabs = new Map();
  const aliases = new Map();
  let counter = 0;
  let prefix = null;
  const keyOf = (ref) => `${ref.target.sessionId || 'root'}:${ref.backendNodeId}`;
  return {
    async ready() { if (prefix === null) { const epoch = await uidEpoch(); prefix = epoch ? `e${epoch}_` : 'e'; } },
    register(tabId, ref) {
      if (!tabs.has(tabId)) tabs.set(tabId, { byUid: new Map(), byKey: new Map() });
      const store = tabs.get(tabId);
      const key = keyOf(ref);
      const uid = store.byKey.get(key) || `${prefix ?? 'e'}${++counter}`;
      store.byKey.set(key, uid); store.byUid.set(uid, ref);
      return uid;
    },
    get: (tabId, uid) => tabs.get(tabId)?.byUid.get(uid),
    drop(tabId, predicate = null) {
      if (!predicate) { tabs.delete(tabId); return; }
      const store = tabs.get(tabId);
      for (const [uid, ref] of store?.byUid || []) if (predicate(ref)) { store.byUid.delete(uid); store.byKey.delete(keyOf(ref)); }
    },
    forgetTab(tabId) { tabs.delete(tabId); aliases.delete(tabId); },
    alias(tabId, frameId) {
      if (!aliases.has(tabId)) aliases.set(tabId, new Map());
      const map = aliases.get(tabId);
      if (!map.has(frameId)) map.set(frameId, `f${map.size + 1}`);
      return map.get(frameId);
    },
    frameId(tabId, value) {
      for (const [frameId, alias] of aliases.get(tabId) || []) if (alias === value) return frameId;
      return value;
    },
  };
}

function walk(axNodes, visit) {
  const byId = new Map(axNodes.map((node) => [node.nodeId, node]));
  const children = new Set(axNodes.flatMap((node) => node.childIds || []));
  const seen = new Set();
  const step = (node, depth, parentName) => {
    if (!node || seen.has(node.nodeId)) return;
    seen.add(node.nodeId);
    const emitted = visit(node, depth, parentName);
    const nextName = emitted ? emitted.name || parentName : parentName;
    for (const id of node.childIds || []) step(byId.get(id), depth + (emitted ? 1 : 0), nextName);
  };
  for (const node of axNodes) if (!children.has(node.nodeId)) step(node, 0, '');
}

export function createSnapshots({ command, frames, call, references, sanitize }) {
  // Returns normalized nodes for every requested frame, already registered with stable uids.
  async function collect(p, { scope = null, maxNodes = 5000, interactiveOnly = false, search = '' } = {}) {
    await references.ready();
    const list = await frames(p.tab_id);
    const wanted = p.frame_id ? references.frameId(p.tab_id, p.frame_id) : null;
    const nodes = [];
    const errors = [];
    let truncated = false;
    for (const frame of list) {
      const alias = references.alias(p.tab_id, frame.frame_id);
      if (wanted && wanted !== frame.frame_id) continue;
      try {
        const response = await command(frame.target, 'Accessibility.getFullAXTree', { frameId: frame.frame_id });
        walk(response.nodes || [], (node, depth, parentName) => {
          const role = node.role?.value || '';
          if (node.ignored || !node.backendDOMNodeId || NOISE_ROLES.has(role)) return null;
          if (scope && !scope.has(node.backendDOMNodeId)) return null;
          const properties = Object.fromEntries((node.properties || []).map((v) => [v.name, v.value?.value]));
          const name = oneLine(sanitize(node.name?.value || ''));
          if (!name && WRAPPER_ROLES.has(role) && !properties.focusable) return null;
          if (role === 'StaticText' && (!name || parentName.includes(name))) return null;
          if (interactiveOnly && !INTERACTIVE_ROLES.has(role) && !properties.focusable) return null;
          const secret = SENSITIVE_NAME.test(name) || properties.protected;
          const value = p.include_field_values && !secret ? oneLine(sanitize(node.value?.value ?? '')) : undefined;
          if (search && !`${role} ${name} ${value || ''}`.toLowerCase().includes(search)) return null;
          if (nodes.length >= maxNodes) { truncated = true; return null; }
          const ref = { target: frame.target, contextId: frame.context_id, backendNodeId: node.backendDOMNodeId, frame_id: frame.frame_id, label: name };
          const entry = { uid: references.register(p.tab_id, ref), frame_id: alias, role, name, states: relevantStates(role, properties), depth };
          if (value) entry.value = value;
          nodes.push(entry);
          return entry;
        });
      } catch (error) {
        if (['CANCELLED', 'TIMEOUT'].includes(error.code)) throw error;
        errors.push({ frame_id: alias, message: sanitize(error.message) });
      }
    }
    return { nodes, errors, truncated, frames: list.map((frame) => ({
      frame_id: references.alias(p.tab_id, frame.frame_id),
      parent_id: frame.parent_id ? references.alias(p.tab_id, frame.parent_id) : null, url: frame.url,
    })) };
  }

  async function subtree(target, backendNodeId) {
    const tree = await command(target, 'DOM.getDocument', { depth: -1, pierce: true }).catch(() => null);
    if (!tree?.root) return null;
    const ids = new Set();
    const visit = (node, inside) => {
      const match = inside || node.backendNodeId === backendNodeId;
      if (match && node.backendNodeId) ids.add(node.backendNodeId);
      for (const child of [...(node.children || []), ...(node.shadowRoots || [])]) visit(child, match);
      if (node.contentDocument) visit(node.contentDocument, match);
    };
    visit(tree.root, false);
    return ids;
  }

  function render(result) {
    const lines = [];
    for (const frame of result.frames) {
      const own = result.nodes.filter((node) => node.frame_id === frame.frame_id);
      if (!own.length) continue;
      lines.push(`${frame.frame_id} ${frame.url}`);
      for (const node of own) lines.push(`${'  '.repeat(Math.min(node.depth, 12) + 1)}${formatNode(node)}`);
    }
    if (!result.nodes.length) lines.push('(no matching nodes)');
    for (const error of result.errors) lines.push(`! ${error.frame_id}: ${error.message}`);
    if (result.truncated) lines.push('… truncated: narrow with selector, uid, search or interactive_only.');
    return lines.join('\n');
  }

  async function snapshot(p, scopeRef = null) {
    const scope = scopeRef ? await subtree(scopeRef.target, scopeRef.backendNodeId) : null;
    const result = await collect(scopeRef ? { ...p, frame_id: p.frame_id || (scopeRef.frame_id ?? undefined) } : p, {
      scope, maxNodes: p.max_nodes || 400, interactiveOnly: Boolean(p.interactive_only), search: String(p.search || '').trim().toLowerCase(),
    });
    if (p.include_geometry) for (const node of result.nodes) {
      if (!GEOMETRY_ROLES.test(node.role)) continue;
      try { node.geometry = await call(references.get(p.tab_id, node.uid), function () { const r = this.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; }); } catch {}
    }
    const base = { tab_id: p.tab_id, truncated: result.truncated, frames: result.frames, errors: result.errors };
    return p.format === 'json' || p.include_geometry ? { ...base, nodes: result.nodes } : { ...base, text: render(result) };
  }

  // Lines describing what appeared, changed or vanished between two collections.
  function diff(before, after, limit = 40) {
    const previous = new Map(before.nodes.map((node) => [node.uid, formatNode(node)]));
    const lines = [];
    for (const node of after.nodes) {
      const line = formatNode(node);
      if (!previous.has(node.uid)) lines.push(`+ ${line}`);
      else if (previous.get(node.uid) !== line) lines.push(`~ ${line}`);
      previous.delete(node.uid);
    }
    for (const line of previous.values()) lines.push(`- ${line}`);
    return lines.length > limit ? [...lines.slice(0, limit), `… ${lines.length - limit} more; take a snapshot`] : lines;
  }
  // What the accessibility tree leaves out: attributes, icon classes and the row or section around each element.
  function describeDom(root) {
    const found = new Map();
    const textOf = (node, limit = 160) => {
      let text = '';
      const visit = (item) => {
        if (text.length > limit || ['SCRIPT', 'STYLE', 'TEXTAREA'].includes(item.nodeName)) return;
        if (item.nodeType === 3) text += ` ${item.nodeValue}`;
        for (const child of item.children || []) visit(child);
      };
      visit(node); return text.replace(/\s+/g, ' ').trim().slice(0, limit);
    };
    const visit = (node, around, frameId) => {
      const attrs = {};
      for (let i = 0; i < (node.attributes || []).length; i += 2) attrs[node.attributes[i]] = node.attributes[i + 1];
      let next = around;
      if (['TR', 'LI', 'FIELDSET'].includes(node.nodeName) || ['row', 'listitem'].includes(attrs.role)) next = { ...around, row: node };
      if (node.nodeType === 1) {
        const icons = [];
        const collectIcons = (item, depth) => {
          const at = (item.attributes || []).indexOf('class');
          if (at >= 0 && (depth > 0 || /(^|[\s-])(fa|icon|glyphicon|bi|mdi)([\s-]|$)/.test(item.attributes[at + 1]))) icons.push(...iconWords(item.attributes[at + 1]));
          if (depth < 3) for (const child of item.children || []) if (['I', 'SPAN', 'SVG', 'IMG'].includes(child.nodeName.toUpperCase())) collectIcons(child, depth + 1);
        };
        if (['A', 'BUTTON', 'I', 'SPAN', 'IMG', 'INPUT', 'DIV', 'LI'].includes(node.nodeName)) collectIcons(node, 0);
        found.set(node.backendNodeId, { frameId, attrs, icons, clickable: 'onclick' in attrs, row: around.row, heading: around.heading, text: () => textOf(node, 80) });
      }
      const scope = { ...next };
      for (const child of [...(node.shadowRoots || []), ...(node.children || [])]) {
        visit(child, { ...scope }, frameId);
        const heading = /^H[1-6]$/.test(child.nodeName) || child.nodeName === 'LEGEND' ? child : (child.children || []).find((item) => /^H[1-6]$/.test(item.nodeName));
        if (heading) scope.heading = heading;
      }
      if (node.contentDocument) visit(node.contentDocument, {}, node.contentDocument.frameId || node.frameId);
    };
    visit(root, {}, null);
    return { found, textOf };
  }

  async function find(p) {
    const collected = await collect(p);
    const list = await frames(p.tab_id);
    const wanted = p.frame_id ? references.frameId(p.tab_id, p.frame_id) : null;
    const items = [];
    const documents = new Map();
    for (const { target } of list) {
      const key = target.sessionId || 'root';
      if (documents.has(key)) continue;
      const tree = await command(target, 'DOM.getDocument', { depth: -1, pierce: true }).catch(() => null);
      documents.set(key, tree?.root ? describeDom(tree.root) : null);
    }
    const describe = (node, dom, textOf) => {
      const { attrs = {}, icons = [], row, heading } = dom || {};
      const attributes = [attrs.title, attrs['data-original-title'], attrs.placeholder, attrs.alt, attrs['aria-label'], attrs.name, attrs.id, attrs['data-testid'], attrs.type === 'search' ? 'search' : ''].filter(Boolean).join(' ');
      return { ...node, attributes, icons, hint: attrs.title || attrs['data-original-title'] || attrs.placeholder || icons.join(' ') || attrs.name || attrs.id || '',
        row: row ? textOf(row) : '', heading: heading ? textOf(heading, 60) : '' };
    };
    const seen = new Set();
    for (const node of collected.nodes) {
      const ref = references.get(p.tab_id, node.uid);
      const doc = documents.get(ref.target.sessionId || 'root');
      seen.add(`${ref.target.sessionId || 'root'}:${ref.backendNodeId}`);
      if (node.role !== 'RootWebArea') items.push(describe(node, doc?.found.get(ref.backendNodeId), doc?.textOf));
    }
    // Icons with a click handler are often invisible to accessibility.
    for (const [key, doc] of documents) for (const [backendNodeId, dom] of doc?.found || []) {
      if (!dom.clickable || seen.has(`${key}:${backendNodeId}`)) continue;
      const frame = list.find((item) => item.frame_id === dom.frameId) || list.find((item) => (item.target.sessionId || 'root') === key);
      if (!frame || (wanted && frame.frame_id !== wanted)) continue;
      const name = oneLine(sanitize(dom.text()));
      const uid = references.register(p.tab_id, { target: frame.target, contextId: frame.context_id, backendNodeId, frame_id: frame.frame_id, label: name });
      items.push(describe({ uid, frame_id: references.alias(p.tab_id, frame.frame_id), role: 'clickable', name, states: {} }, dom, doc.textOf));
    }
    for (const item of items) item.context = `${item.row} ${item.heading}`;
    const { confident, results, total } = rank(p.query, items, p.max_results || 8);
    if (!results.length) return { text: `No element matches ${JSON.stringify(p.query)}. Try other words or browser_snapshot.` };
    const lines = results.map(({ item }) => {
      const extra = [!item.name && item.hint ? `hint=${JSON.stringify(oneLine(sanitize(item.hint)).slice(0, 60))}` : '',
        item.row && item.row !== item.name ? `row=${JSON.stringify(oneLine(sanitize(item.row)).slice(0, 80))}` : item.heading ? `under=${JSON.stringify(oneLine(sanitize(item.heading)).slice(0, 60))}` : ''].filter(Boolean).join(' ');
      return `${formatNode(item)}${item.frame_id !== 'f1' ? ` frame=${item.frame_id}` : ''}${extra ? ` ${extra}` : ''}`;
    });
    if (!confident) lines.unshift('No clear match. Closest elements, check before using:');
    if (total > results.length) lines.push(`(${total - results.length} weaker matches omitted)`);
    return { text: lines.join('\n') };
  }
  return { collect, snapshot, diff, find };
}
