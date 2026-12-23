import test from 'node:test';
import assert from 'node:assert/strict';
import { keyEvent, keyText } from '../extension/keys.js';
import { protocolError } from '../extension/controller.js';

test('characters use the code of their key, never the code of another key', () => {
  const editing = new Set([8, 9, 13, 27, 33, 34, 35, 36, 37, 38, 39, 40, 45, 46]);
  for (let code = 33; code < 127; code++) assert.ok(!editing.has(keyEvent(String.fromCharCode(code)).windowsVirtualKeyCode), String.fromCharCode(code));
  assert.deepEqual(keyEvent('a'), { key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65 });
  assert.deepEqual(keyEvent('!'), { key: '!', code: 'Digit1', windowsVirtualKeyCode: 49 });
  assert.deepEqual(keyEvent('Space'), { key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  assert.equal(keyText('Enter'), '\r'); assert.equal(keyText('\u{1F600}'), '\u{1F600}'); assert.equal(keyText('Tab'), undefined);
});
test('known protocol errors get codes, others pass unchanged', () => {
  assert.equal(protocolError(new Error('{"code":-32000,"message":"No node with given id found"}')).code, 'STALE_TARGET');
  assert.equal(protocolError(new Error('Node does not have a layout object')).code, 'ELEMENT_NOT_VISIBLE');
  const other = new Error('Something else'); assert.equal(protocolError(other), other);
});
