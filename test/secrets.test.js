import test from 'node:test';
import assert from 'node:assert/strict';
import { Secrets } from '../src/secrets.js';

test('typed text is released only when its own step is confirmed not sensitive', () => {
  const secrets = new Secrets();
  const settle = secrets.hold([{ action: 'fill', text: 'Sample Person' }, { action: 'fill', text: 'hunter22' }, { action: 'fill', text: 'marked-one', sensitive: true }, { action: 'fill', text: 'never-ran' }]);
  assert.equal(secrets.redact('Sample Person'), '[redacted]', 'hidden while in flight');
  settle([{ sensitive: false }, { sensitive: true }, { sensitive: false }]);
  assert.equal(secrets.redact('Sample Person hunter22 marked-one never-ran'), 'Sample Person [redacted] [redacted] [redacted]');
});
test('the same text stays hidden if any use of it was sensitive', () => {
  const secrets = new Secrets();
  const one = secrets.hold([{ action: 'fill', text: 'same-text' }]); const two = secrets.hold([{ action: 'fill', text: 'same-text' }]);
  one([{ sensitive: false }]); assert.equal(secrets.redact('same-text'), '[redacted]');
  two([{ sensitive: true }]); assert.equal(secrets.redact('same-text'), '[redacted]');
});
