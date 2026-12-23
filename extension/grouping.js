export const GROUP_COLORS = ['blue', 'cyan', 'purple', 'orange', 'green', 'pink', 'yellow', 'red'];

export const GROUP_COLOR_HEX = {
  blue: '#3b82f6',
  cyan: '#06b6d4',
  purple: '#a855f7',
  orange: '#f97316',
  green: '#22c55e',
  pink: '#ec4899',
  yellow: '#eab308',
  red: '#ef4444',
  grey: '#64748b',
};

export function groupColorForTitle(title) {
  const clean = String(title || 'AI').trim();
  if (!clean || clean === 'AI') return 'blue';
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i++) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return GROUP_COLORS[(hash >>> 0) % GROUP_COLORS.length];
}

export async function findTabGroupByTitle(api, title, preferredWindowId = null) {
  if (typeof api.tabGroups?.query !== 'function') return null;
  const clean = String(title || '').trim();
  if (!clean) return null;
  const groups = await api.tabGroups.query({});
  const matches = (groups || []).filter((group) => String(group.title || '').trim() === clean);
  if (!matches.length) return null;
  if (preferredWindowId !== null && preferredWindowId !== undefined) {
    const sameWindow = matches.find((group) => group.windowId === preferredWindowId);
    if (sameWindow) return sameWindow;
  }
  return matches[0];
}

export async function ensureTabGroup({ api, tabId, windowId, storageKey, title, color }) {
  const cleanTitle = String(title || 'AI').trim() || 'AI';
  const targetColor = color || groupColorForTitle(cleanTitle);

  let existing = await findTabGroupByTitle(api, cleanTitle, windowId);
  let storedState = null;

  if (!existing && storageKey && api.storage?.session?.get) {
    const stored = await api.storage.session.get(storageKey);
    storedState = stored?.[storageKey] || null;
    if (storedState && (!storedState.title || storedState.title === cleanTitle)) {
      try {
        const candidate = await api.tabGroups.get(storedState.groupId);
        if (candidate && candidate.windowId === storedState.windowId) {
          existing = candidate;
        }
      } catch {
        // Group or window closed since it was saved.
      }
    }
  }

  if (existing) {
    if (existing.windowId !== windowId && typeof api.tabs?.move === 'function') {
      await api.tabs.move(tabId, { windowId: existing.windowId, index: -1 });
    }
    await api.tabs.group({ tabIds: [tabId], groupId: existing.id });
    if (existing.title !== cleanTitle || existing.color !== targetColor || existing.collapsed) {
      await api.tabGroups.update(existing.id, { title: cleanTitle, color: targetColor, collapsed: false });
    }
    if (storageKey && api.storage?.session?.set) {
      await api.storage.session.set({ [storageKey]: { groupId: existing.id, windowId: existing.windowId } });
    }
    return existing.id;
  }

  const groupId = await api.tabs.group({ tabIds: [tabId] });
  await api.tabGroups.update(groupId, { title: cleanTitle, color: targetColor, collapsed: false });
  if (storageKey && api.storage?.session?.set) {
    await api.storage.session.set({ [storageKey]: { groupId, windowId } });
  }
  return groupId;
}
