// chrome.tabs reports the active tab as the opener, which is wrong when a background tab opens a page.
// Page.windowOpen names the real source, so a new tab is matched to it by address.
const blank = (url) => !url || url === 'about:blank';

export function createPopupTracker({ now = Date.now, ttl = 3000 } = {}) {
  let expected = [];
  const fresh = () => { expected = expected.filter((item) => now() - item.at < ttl); return expected; };
  return {
    opened(tabId, url) { fresh().push({ tabId, url: url || '', at: now() }); },
    pending() { return fresh().length > 0; },
    /** Source tab for a new tab showing `url`; each announcement is used once. */
    claim(url) {
      const index = fresh().findIndex((item) => item.url === url || (blank(item.url) && blank(url)));
      return index < 0 ? null : expected.splice(index, 1)[0].tabId;
    },
  };
}

/** The address may not be known yet when the tab is created. */
export async function findSource(tracker, tab, readTab, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 30 } = {}) {
  let current = tab;
  for (let i = 0; i < tries && current && tracker.pending(); i++) {
    const url = current.pendingUrl || current.url;
    if (url) { const source = tracker.claim(url); if (source !== null) return source; if (!blank(url)) return null; }
    await wait(50);
    current = await readTab(tab.id);
  }
  return current && blank(current.pendingUrl || current.url) ? tracker.claim('') : null;
}
