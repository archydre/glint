import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { TestReports, renderReport } from '../src/reports.js';
import { mapStrings } from '../src/redaction.js';

test('report preserves failure, escapes HTML, excludes arguments and masks secrets safely', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-report-')); t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const reports = new TestReports(directory, (value) => String(value).replaceAll('secret', '[redacted]'));
  reports.start('<script>secret</script>');
  await reports.record('browser_act', { tab_id: 1, text: 'secret', files: ['/private/file'], duration_ms: 1 }, { passed: true });
  await reports.record('browser_assert', { tab_id: 1, duration_ms: 2 }, { passed: false }, null, { console: { entries: [{ text: 'secret' }] }, screenshot: { data: Buffer.from('png fixture').toString('base64') } });
  const result = await reports.finish({ cleanup: { restored: true } });
  assert.equal(result.status, 'failed');
  const report = await fs.readFile(result.json_path, 'utf8'); const html = await fs.readFile(result.html_path, 'utf8');
  assert.ok(!report.includes('secret')); assert.ok(!report.includes('/private/file'));
  assert.ok(!html.includes('<script>')); assert.ok(html.includes('&lt;script&gt;'));
  assert.equal((await fs.readFile(path.join(path.dirname(result.json_path), 'failure-2.png'), 'utf8')), 'png fixture');
  assert.equal((await fs.stat(result.json_path)).mode & 0o777, 0o600);
});

test('empty and incomplete reports cannot pass', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-report-')); t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const reports = new TestReports(directory);
  reports.start('empty'); assert.equal((await reports.finish()).status, 'error');
  reports.start('cancelled'); await reports.record('browser_act', {}, {}, Object.assign(new Error('cancelled'), { code: 'CANCELLED' }));
  assert.equal((await reports.finish()).status, 'cancelled');
  reports.start('cleanup failed'); await reports.record('browser_assert', {}, { passed: true });
  assert.equal((await reports.finish({ cleanup: { restored: false } })).status, 'error');
});

test('redaction traverses values without corrupting JSON numbers or keys', () => {
  const result = mapStrings({ 'schema1': 123, value: '123', nested: ['x123', false] }, (value) => value.replaceAll('123', '[redacted]'));
  assert.deepEqual(result, { schema1: 123, value: '[redacted]', nested: ['x[redacted]', false] });
  assert.ok(renderReport({ name: '<img src=x>', status: 'error', steps: [] }).includes('&lt;img src=x&gt;'));
});
