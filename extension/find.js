// Ranked word search over page elements. There is no model behind it: it matches words, synonyms, icons and context.
const GROUPS = [
  'salvar gravar save gravacao floppy disk', 'excluir apagar deletar remover exclusao delete remove trash lixeira', 'editar alterar modificar edicao edit pencil pen',
  'buscar busca pesquisar pesquisa procurar localizar consultar consulta search find lupa magnifier', 'novo nova adicionar criar incluir cadastrar add new create plus', 'fechar close times xmark dismiss',
  'cancelar cancel', 'confirmar confirm ok check', 'entrar login signin logar acessar', 'sair logout signout', 'baixar download', 'enviar submit send upload', 'anexar anexo attach attachment paperclip',
  'imprimir impressao print printer impressora', 'filtrar filtro filter funnel', 'limpar clear eraser reset', 'atualizar recarregar refresh reload sync', 'voltar back previous anterior', 'avancar proximo proxima next forward continuar continue',
  'visualizar ver view eye olho detalhes details', 'configuracao configuracoes ajustes settings config cog gear preferencias', 'usuario user pessoa perfil profile account conta', 'senha password', 'email mail correio envelope',
  'nome name', 'telefone phone celular', 'data date calendario calendar', 'carrinho cart basket', 'comprar buy', 'menu bars hamburger', 'inicio home pagina', 'ajuda help question', 'notificacao notificacoes notification bell sino', 'copiar copy clone duplicar',
  'exportar export', 'importar import', 'planilha excel spreadsheet', 'total soma sum', 'cidade city', 'endereco address',
].map((line) => line.split(' '));
const SYNONYMS = new Map();
for (const group of GROUPS) for (const word of group) SYNONYMS.set(word, new Set([...(SYNONYMS.get(word) || []), ...group]));
const TYPES = [
  [['botao', 'button', 'botoes'], ['button', 'link', 'menuitem', 'clickable']],
  [['campo', 'field', 'input', 'caixa', 'bar', 'barra', 'box'], ['textbox', 'searchbox', 'combobox', 'spinbutton']],
  [['link', 'atalho'], ['link']], [['aba', 'tab'], ['tab', 'link']], [['checkbox', 'marcador'], ['checkbox', 'switch', 'radio']],
  [['lista', 'select', 'combo', 'dropdown', 'seletor'], ['combobox', 'listbox']], [['titulo', 'heading', 'title'], ['heading']], [['imagem', 'image', 'foto', 'logo'], ['image', 'img']],
  [['icone', 'icon'], ['button', 'link', 'image', 'img', 'clickable']],
];
const TYPE_OF = new Map(TYPES.flatMap(([words, roles]) => words.map((word) => [word, roles])));
const STOP = new Set('a o as os um uma de do da dos das no na nos nas em para por pra com e ou que the an of in on for to with and or at by se ao'.split(' '));
const ICON_NOISE = new Set('fa fas far fal fab fw bi mdi icon icons ico glyphicon material solid regular lg sm xs svg i o'.split(' '));
const INTERACTIVE = new Set(['button', 'link', 'textbox', 'searchbox', 'checkbox', 'combobox', 'radio', 'slider', 'spinbutton', 'menuitem', 'tab', 'switch', 'option', 'clickable', 'listbox', 'treeitem']);

export const words = (text) => String(text ?? '').replace(/([a-z])([A-Z])/g, '$1 $2').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) || [];
export const iconWords = (classes) => words(classes).filter((word) => !ICON_NOISE.has(word));

// How well one query word is covered by a list of words: exact, synonym, then shared beginning.
function match(token, list, [exact, synonym, partial]) {
  if (list.includes(token)) return exact;
  const alike = SYNONYMS.get(token);
  if (alike && list.some((word) => alike.has(word))) return synonym;
  if (token.length >= 4 && list.some((word) => word.length >= 4 && (word.startsWith(token) || token.startsWith(word)))) return partial;
  return 0;
}

// items: { uid, role, name, attributes, icons, context }. Returns { confident, results: [{ item, score }] }.
export function rank(query, items, limit = 8) {
  const all = words(query).filter((word) => !STOP.has(word));
  const roles = new Set(all.flatMap((word) => TYPE_OF.get(word) || []));
  const content = all.filter((word) => !TYPE_OF.has(word));
  const tokens = content.length ? content : all;
  if (!tokens.length) return { confident: false, results: [] };
  const phrase = words(query).join(' ');
  const scored = [];
  items.forEach((item, index) => {
    const name = words(item.name); const attributes = words(item.attributes); const icons = item.icons || []; const context = words(item.context);
    let sum = 0; let covered = 0; let own = 0;
    for (const token of tokens) {
      const inside = Math.max(match(token, name, [1, 0.85, 0.55]), match(token, attributes, [0.75, 0.6, 0.4]), match(token, icons, [0.75, 0.7, 0.4]));
      const around = match(token, context, [0.45, 0.2, 0]);
      const best = Math.max(inside, around);
      sum += best; if (best) covered++; if (inside) own++;
    }
    const typed = roles.has(item.role);
    // Context alone matches every element of a row, so it only counts for the kind of element that was asked for.
    if (!own && !(typed && (covered || !content.length))) return;
    let score = sum / tokens.length;
    if (name.length && name.join(' ') === phrase) score += 0.3;
    if (roles.size) score += typed ? 0.25 : -0.2;
    score += INTERACTIVE.has(item.role) ? 0.1 : item.role === 'heading' && roles.has('heading') ? 0 : -0.15;
    scored.push({ item, score, index, confident: covered === tokens.length && score >= 0.5 });
  });
  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const confident = Boolean(scored[0]?.confident);
  const floor = (scored[0]?.score || 0) * (confident ? 0.6 : 0.4);
  return { confident, results: scored.filter((entry) => entry.score >= floor).slice(0, limit), total: scored.length };
}
