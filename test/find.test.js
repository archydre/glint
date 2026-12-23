import test from 'node:test';
import assert from 'node:assert/strict';
import { iconWords, rank, words } from '../extension/find.js';

const item = (uid, role, name, extra = {}) => ({ uid, role, name, attributes: '', icons: [], context: '', ...extra });
const page = [
  item('e1', 'heading', 'Produtos'), item('e2', 'button', 'Gravar'), item('e3', 'searchbox', '', { attributes: 'Digite para pesquisar' }),
  item('e4', 'link', '', { icons: ['trash'], context: 'Produto 122 Ativo' }), item('e5', 'link', '', { icons: ['pencil'], context: 'Produto 122 Ativo' }),
  item('e6', 'link', '', { icons: ['trash'], context: 'Produto 123 Ativo' }), item('e7', 'link', '', { icons: ['pencil'], context: 'Produto 123 Ativo' }),
  item('e8', 'textbox', 'Descrição'), item('e9', 'StaticText', 'Clique em gravar para concluir'),
];
const top = (query) => { const { confident, results } = rank(query, page); return [confident, results[0]?.item.uid]; };

test('find understands synonyms, accents, types, icons and the row around an element', () => {
  assert.deepEqual(top('botão salvar'), [true, 'e2']);
  assert.deepEqual(top('save button'), [true, 'e2']);
  assert.deepEqual(top('campo de busca'), [true, 'e3']);
  assert.deepEqual(top('descricao'), [true, 'e8']);
  assert.deepEqual(top('excluir produto 123'), [true, 'e6']);
  assert.deepEqual(top('editar do produto 123'), [true, 'e7']);
});
test('find does not present a weak match as certain', () => {
  assert.equal(rank('emitir segunda via', page).results.length, 0);
  assert.equal(rank('gravar rascunho azul', page).confident, false);
  assert.equal(rank('de para com', page).results.length, 0);
  assert.equal(rank('produto 123', page).results.some(({ item }) => item.role === 'link'), false, 'context alone is not a match');
});
test('word splitting', () => {
  assert.deepEqual(words('btnSalvarItem-Novo'), ['btn', 'salvar', 'item', 'novo']);
  assert.deepEqual(iconWords('fa fa-trash fa-lg'), ['trash']);
});
