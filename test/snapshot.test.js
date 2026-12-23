import test from 'node:test';
import assert from 'node:assert/strict';
import { pickNode } from '../extension/locator.js';
import { setup } from './helpers/fake-api.js';

const v = (value) => ({ value });
const ax = [
  { nodeId: '1', backendDOMNodeId: 1, role: v('RootWebArea'), name: v('App'), childIds: ['2', '4', '6'] },
  { nodeId: '2', backendDOMNodeId: 2, role: v('button'), name: v('Salvar'), childIds: ['3'], properties: [{ name: 'focusable', value: v(true) }, { name: 'disabled', value: v(true) }] },
  { nodeId: '3', backendDOMNodeId: 3, role: v('StaticText'), name: v('Salvar') },
  { nodeId: '4', backendDOMNodeId: 4, role: v('generic'), name: v(''), childIds: ['5'] },
  { nodeId: '5', backendDOMNodeId: 5, role: v('checkbox'), name: v('Ativo'), properties: [{ name: 'checked', value: v('false') }] },
  { nodeId: '6', backendDOMNodeId: 6, role: v('StaticText'), name: v('Total') },
];
const send = async (_t, method) => method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'LONG-FRAME-ID', url: 'https://example.test/' } } }
  : method === 'Accessibility.getFullAXTree' ? { nodes: ax } : {};

test('snapshot is a compact tree without duplicated text and keeps uids stable', async () => {
  const { controller, emit } = setup({ send });
  const first = (await controller.dispatch('snapshot', { tab_id: 1 })).text;
  assert.equal(first, ['f1 https://example.test/', '  RootWebArea "App" [e1]', '    button "Salvar" [e2] disabled', '    checkbox "Ativo" [e3] checked=false', '    StaticText "Total" [e4]'].join('\n'));
  assert.equal((await controller.dispatch('snapshot', { tab_id: 1 })).text, first);
  assert.match((await controller.dispatch('snapshot', { tab_id: 1, search: 'ativo' })).text, /\[e3\]/);
  emit(1, 'Page.frameNavigated', { frame: { id: 'other', parentId: 'LONG-FRAME-ID' } });
  assert.equal((await controller.dispatch('snapshot', { tab_id: 1 })).text, first, 'another frame navigating keeps uids');
  emit(1, 'Page.frameNavigated', { frame: { id: 'LONG-FRAME-ID' } });
  await assert.rejects(controller.dispatch('act', { tab_id: 1, action: 'click', uid: 'e2' }), { code: 'STALE_TARGET' });
  assert.doesNotMatch((await controller.dispatch('snapshot', { tab_id: 1 })).text, /\[e2\]/, 'expired uids are never reused');
});
test('uids differ after the extension restarts', async () => {
  const { controller } = setup({ send, uidEpoch: async () => 3 });
  assert.match((await controller.dispatch('snapshot', { tab_id: 1 })).text, /\[e3_1\]/);
});
test('locator prefers exact names and refuses to guess', () => {
  const nodes = [
    { uid: 'e1', role: 'heading', name: 'Salvar' }, { uid: 'e2', role: 'button', name: 'Salvar' }, { uid: 'e3', role: 'button', name: 'Salvar e sair' },
    { uid: 'e4', role: 'link', name: 'Editar' }, { uid: 'e5', role: 'link', name: 'Editar' },
  ];
  assert.equal(pickNode(nodes, { name: 'salvar' }).uid, 'e2');
  assert.equal(pickNode(nodes, { role: 'button', name: 'e sair' }).uid, 'e3');
  assert.equal(pickNode(nodes, { name: 'Editar', nth: 2 }).uid, 'e5');
  assert.throws(() => pickNode(nodes, { name: 'Editar' }), (e) => e.code === 'AMBIGUOUS_TARGET' && /\[e4\]/.test(e.message) && /\[e5\]/.test(e.message));
  assert.throws(() => pickNode(nodes, { role: 'button', name: 'Salvar tudo' }), (e) => e.code === 'ELEMENT_NOT_FOUND' && /\[e2\]/.test(e.message));
});
