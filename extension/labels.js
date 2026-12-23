// Words shown to the user in the side panel and in recordings.
export const ACTIONS = {
  click: 'Clicked', double_click: 'Double-clicked', triple_click: 'Triple-clicked', right_click: 'Right-clicked', fill: 'Filled', autocomplete: 'Chose a suggestion', type_text: 'Typed', press_key: 'Pressed a key',
  select: 'Selected', check: 'Checked', uncheck: 'Unchecked', clear: 'Cleared', focus: 'Focused', scroll: 'Scrolled the page', scroll_into_view: 'Scrolled to', navigate: 'Navigated',
  drag: 'Dragged', upload: 'Uploaded a file', hover: 'Hovered', move: 'Moved the mouse', tap: 'Tapped', swipe: 'Swiped', pinch: 'Pinched',
  close: 'Closed the tab', reload: 'Reloaded', back: 'Went back', forward: 'Went forward', activate: 'Activated the tab', adopt: 'Took over the tab', close_group: 'Closed the group', close_mine: 'Closed its tabs', keep_open: 'Kept the tab open',
  start: 'Started recording', stop: 'Saved the GIF', cancel: 'Discarded the recording',
};
export const METHODS = {
  open: 'Opened a tab', snapshot: 'Read the page', find: 'Searched the page', batch: 'Ran a batch', fill_form: 'Filled a form', wait_for: 'Waited for the page', assert: 'Checked', evaluate: 'Ran a script', extract: 'Extracted data',
  storage: 'Accessed storage', screenshot: 'Took a screenshot', emulate: 'Changed the emulation', network_mock: 'Intercepted the network', network_body: 'Read a network response', cdp: 'Used CDP', dialog: 'Answered a dialog',
};
const PREPOSITION = { press_key: 'in', type_text: 'in', autocomplete: 'in', upload: 'to', hover: 'over' };
export function describeAction({ method, action, target }) {
  const text = ACTIONS[action] || METHODS[method] || method || '';
  return target ? `${text}${PREPOSITION[action] ? ` ${PREPOSITION[action]}` : ''} “${target}”` : text;
}
