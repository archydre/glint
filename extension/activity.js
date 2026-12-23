// Shared history and user -> agent mailbox. Never stores typed text, scripts or page bodies.
const KEY = 'glintActivity';
const LIMIT = 200;
const MAX_MESSAGES = 20;

export function createActivity({ storage, now = Date.now }) {
  let state = null;
  let loading = null;
  let writing = Promise.resolve();
  const load = () => loading ||= storage.get(KEY).then((stored) => {
    state = { entries: [], messages: {}, agents: {}, sequence: 0, ...(stored?.[KEY] || {}) };
    return state;
  });
  const save = () => { writing = writing.then(() => storage.set({ [KEY]: state })).catch(() => {}); return writing; };
  return {
    load,
    // Synchronous on purpose: polled by browser_wait.
    hasMessages: (clientId) => Boolean(state?.messages[clientId]?.length),
    async add(entry) {
      await load();
      const item = { id: ++state.sequence, at: now(), ...entry };
      state.entries = [...state.entries, item].slice(-LIMIT);
      await save(); return item;
    },
    async seeAgent(clientId, info) {
      if (!clientId) return;
      await load();
      const known = state.agents[clientId];
      const next = { name: String(info?.name || known?.name || 'agente').slice(0, 40), group: String(info?.group || known?.group || 'AI').slice(0, 64) };
      if (known?.name === next.name && known?.group === next.group) return;
      state.agents[clientId] = next; await save();
    },
    async forgetAgent(clientId) { await load(); delete state.agents[clientId]; delete state.messages[clientId]; await save(); },
    async send(clientId, message) {
      await load();
      state.messages[clientId] = [...(state.messages[clientId] || []), message].slice(-MAX_MESSAGES);
      await save();
    },
    // Taking removes: each message is delivered once. put() returns them if delivery failed.
    async take(clientId) {
      await load();
      const list = state.messages[clientId];
      if (!list?.length) return [];
      delete state.messages[clientId]; await save(); return list;
    },
    async put(clientId, list) { await load(); state.messages[clientId] = [...list, ...(state.messages[clientId] || [])]; await save(); },
    async view() { await load(); return { entries: state.entries, agents: state.agents }; },
  };
}
