// Words shown to the user in the side panel and in recordings.
export const ACTIONS = {
  click: 'Clicou', double_click: 'Clicou duas vezes', triple_click: 'Clicou três vezes', right_click: 'Clicou com o botão direito', fill: 'Preencheu', type_text: 'Digitou', press_key: 'Pressionou tecla',
  select: 'Selecionou', check: 'Marcou', uncheck: 'Desmarcou', clear: 'Limpou', focus: 'Focou', scroll: 'Rolou a página', scroll_into_view: 'Rolou até', navigate: 'Navegou',
  drag: 'Arrastou', upload: 'Enviou arquivo', hover: 'Passou o mouse', move: 'Moveu o mouse', tap: 'Tocou', swipe: 'Deslizou', pinch: 'Fez pinça',
  close: 'Fechou a aba', reload: 'Recarregou', back: 'Voltou', forward: 'Avançou', activate: 'Ativou a aba', adopt: 'Assumiu a aba', close_group: 'Fechou o grupo', close_mine: 'Fechou suas abas', keep_open: 'Manteve a aba aberta',
  start: 'Começou a gravar', stop: 'Gerou o GIF', cancel: 'Descartou a gravação',
};
export const METHODS = {
  open: 'Abriu uma aba', snapshot: 'Leu a página', find: 'Procurou na página', batch: 'Executou um lote', wait_for: 'Aguardou a página', assert: 'Verificou', evaluate: 'Executou script', extract: 'Extraiu dados',
  storage: 'Acessou o armazenamento', screenshot: 'Capturou a tela', emulate: 'Mudou a emulação', network_mock: 'Interceptou a rede', network_body: 'Leu uma resposta de rede', cdp: 'Usou o CDP', dialog: 'Respondeu a um diálogo',
};
const NEEDS_EM = new Set(['click', 'double_click', 'triple_click', 'right_click', 'tap', 'hover', 'press_key', 'type_text']);
export function describeAction({ method, action, target }) {
  const text = ACTIONS[action] || METHODS[method] || method || '';
  return target ? `${text}${NEEDS_EM.has(action) ? ' em' : ''} “${target}”` : text;
}
