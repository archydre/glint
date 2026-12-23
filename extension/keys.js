// Keyboard events as a US keyboard sends them. The numeric code matters: using the character's own code would turn "." into Delete.
const NAMED = { Enter: 13, Tab: 9, Escape: 27, Backspace: 8, Delete: 46, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34 };
const PUNCTUATION = [[';:', 186, 'Semicolon'], ['=+', 187, 'Equal'], [',<', 188, 'Comma'], ['-_', 189, 'Minus'], ['.>', 190, 'Period'], ['/?', 191, 'Slash'], ['`~', 192, 'Backquote'],
  ['[{', 219, 'BracketLeft'], ['\\|', 220, 'Backslash'], [']}', 221, 'BracketRight'], ['\'"', 222, 'Quote']];

export function keyEvent(value) {
  const key = value === 'Space' ? ' ' : value === '\n' ? 'Enter' : value;
  if (key === ' ') return { key, code: 'Space', windowsVirtualKeyCode: 32 };
  if (/^[a-z]$/i.test(key)) return { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
  const digit = /^\d$/.test(key) ? Number(key) : key.length === 1 ? ')!@#$%^&*('.indexOf(key) : -1;
  if (digit >= 0) return { key, code: `Digit${digit}`, windowsVirtualKeyCode: 48 + digit };
  const mark = key.length === 1 && PUNCTUATION.find(([keys]) => keys.includes(key));
  if (mark) return { key, code: mark[2], windowsVirtualKeyCode: mark[1] };
  // Accented letters and emoji have no key of their own; the text still goes in.
  return { key, code: [...key].length === 1 ? '' : key, windowsVirtualKeyCode: NAMED[key] || 0 };
}
// What the key writes. Enter needs it too: forms are submitted by the resulting keypress.
export const keyText = (key) => key === 'Enter' ? '\r' : [...key].length === 1 ? key : undefined;
