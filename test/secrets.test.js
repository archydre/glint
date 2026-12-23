import test from 'node:test';
import assert from 'node:assert/strict';
import { Secrets, typedOutcomes } from '../src/secrets.js';

test('typed text is released only when its own step is confirmed not sensitive', () => {
  const secrets = new Secrets();
  const settle = secrets.hold([{ action: 'fill', text: 'Sample Person' }, { action: 'fill', text: 'hunter22' }, { action: 'fill', text: 'marked-one', sensitive: true }, { action: 'fill', text: 'never-ran' }]);
  assert.equal(secrets.redact('Sample Person'), '[redacted]', 'hidden while in flight');
  settle([{ sensitive: false }, { sensitive: true }, { sensitive: false }, undefined]);
  assert.equal(secrets.redact('Sample Person hunter22 marked-one never-ran'), 'Sample Person [redacted] [redacted] [redacted]');
});
test('the same text stays hidden if any use of it was sensitive', () => {
  const secrets = new Secrets();
  const one = secrets.hold([{ action: 'fill', text: 'same-text' }]); const two = secrets.hold([{ action: 'fill', text: 'same-text' }]);
  one([{ sensitive: false }]); assert.equal(secrets.redact('same-text'), '[redacted]');
  two([{ sensitive: true }]); assert.equal(secrets.redact('same-text'), '[redacted]');
});
test('a stopped batch releases what never ran and keeps what failed midway', () => {
  const steps = ['first', 'midway', 'never-ran', 'marked'].map((text) => ({ action: 'fill', text: `${text}-text`, sensitive: text === 'marked' }));
  const all = steps.map((step) => step.text).join(' ');
  const after = (result, error) => { const secrets = new Secrets(); secrets.hold(steps)(typedOutcomes({ steps }, result, error)); return secrets.redact(all); };
  const results = [{ result: { sensitive: false } }];
  assert.equal(after({ failed_index: 1, results, error: { code: 'TIMEOUT' } }), 'first-text [redacted] never-ran-text [redacted]');
  assert.equal(after({ failed_index: 1, results, error: { code: 'ELEMENT_NOT_FOUND' } }), 'first-text midway-text never-ran-text [redacted]');
  assert.equal(after(undefined, { code: 'CANCELLED' }), '[redacted] [redacted] [redacted] [redacted]');
});
test('form fields are released one by one', () => {
  const secrets = new Secrets(); const fields = { Name: 'plain-text', Password: 'secret-text', Gone: 'unknown-text' };
  secrets.hold(Object.values(fields).map((text) => ({ action: 'fill', text })))(typedOutcomes({ fields }, { fields: { Name: { sensitive: false }, Password: { sensitive: true } } }));
  assert.equal(secrets.redact('plain-text secret-text unknown-text'), 'plain-text [redacted] [redacted]');
});
