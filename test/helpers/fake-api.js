import { createController } from '../../extension/controller.js';

export function setup({ send = async () => ({}), ...options } = {}) {
  const listeners = {};
  const on = (name) => ({ addListener: (fn) => { (listeners[name] ||= []).push(fn); } });
  const sent = [];
  const api = {
    tabs: { get: async (id) => ({ id, windowId: 1, url: 'https://example.test/', title: 'T', status: 'complete' }), update: async () => {}, remove: async () => {}, onRemoved: on('removed') },
    windows: { update: async () => {} },
    debugger: { sendCommand: async (target, method, params) => { sent.push({ target, method, params }); return (await send(target, method, params)) ?? {}; }, onEvent: on('event'), onDetach: on('detach') },
    downloads: { onCreated: on('created'), onChanged: on('changed'), search: async () => [] },
  };
  const controller = createController({
    api, requireTab: async (id) => ({ id, windowId: 1, mcpOwned: true }), ensureDebugger: async () => {}, adopt: async () => {},
    diagnostics: async () => ({ entries: [], requests: [] }), ...options,
  });
  return { controller, api, sent, emit: (tabId, method, params = {}) => listeners.event.forEach((fn) => fn({ tabId }, method, params)) };
}
export const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
