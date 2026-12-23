import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { mapStrings } from './redaction.js';

export class TestReports {
  constructor(directory, sanitize = String) { this.directory = directory; this.sanitize = sanitize; this.active = null; }
  start(name) {
    if (this.active) throw Object.assign(new Error('Finish the current test before starting another.'), { code: 'TEST_ACTIVE' });
    this.active = { id: randomUUID(), name: this.sanitize(name), started_at: new Date().toISOString(), steps: [] };
    return { id: this.active.id, name: this.active.name };
  }
  async record(method, params, result, error, evidence) {
    if (!this.active) return;
    const step = { method, action: params.action, tab_id: params.tab_id, case: this.sanitize(params.case_name || 'default'),
      timestamp: new Date().toISOString(), duration_ms: params.duration_ms,
      status: error ? error.code === 'CANCELLED' ? 'cancelled' : 'error' : result?.passed === false ? 'failed' : 'passed' };
    if (method === 'browser_batch') {
      const { completed, failed_index, error } = result || {};
      const results = result?.results?.map((entry) => { const { value, selected, ...kept } = entry.result || {}; return { ...entry, result: kept }; });
      step.batch = mapStrings({ completed, failed_index, error, results }, this.sanitize);
    }
    if (method === 'browser_assert') step.assertion = mapStrings({ condition: params.condition || 'text', selector: params.selector, expected: params.expected ?? params.text, actual: result?.actual, passed: result?.passed }, this.sanitize);
    if (error) step.error = { code: error.code || 'BROWSER_ERROR', message: this.sanitize(error.message) };
    // Never persist tool arguments, expression source, file paths or response bodies.
    if (evidence) {
      const { screenshot, ...diagnostics } = evidence;
      step.diagnostics = mapStrings(diagnostics, this.sanitize);
      if (screenshot?.data) {
        const directory = path.join(this.directory, this.active.id);
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        const filename = `failure-${this.active.steps.length + 1}.png`;
        await fs.writeFile(path.join(directory, filename), Buffer.from(screenshot.data, 'base64'), { mode: 0o600 });
        step.screenshot = filename;
      }
    }
    this.active.steps.push(step);
  }
  async finish({ cancelled = false, cleanup, diagnostics } = {}) {
    if (!this.active) throw Object.assign(new Error('No active test.'), { code: 'NO_TEST' });
    const report = { ...this.active, finished_at: new Date().toISOString(), cleanup, diagnostics };
    report.status = cancelled || report.steps.some((s) => s.status === 'cancelled') ? 'cancelled'
      : cleanup?.restored === false || report.steps.some((s) => s.status === 'error') ? 'error'
      : report.steps.some((s) => s.status === 'failed') ? 'failed' : report.steps.length ? 'passed' : 'error';
    if (!report.steps.length) report.reason = 'No test steps were executed.';
    const directory = path.join(this.directory, report.id);
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const jsonPath = path.join(directory, 'report.json'); const htmlPath = path.join(directory, 'report.html');
    const clean = mapStrings(report, this.sanitize);
    await fs.writeFile(jsonPath, JSON.stringify(clean, null, 2) + '\n', { mode: 0o600 });
    await fs.writeFile(htmlPath, renderReport(clean), { mode: 0o600 });
    this.active = null;
    return { id: report.id, status: report.status, steps: report.steps.length, json_path: jsonPath, html_path: htmlPath };
  }
}
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function renderReport(report) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"><title>${escape(report.name)}</title><style>body{font:16px system-ui;max-width:1000px;margin:40px auto;padding:20px;background:#101820;color:#edf5fa}article{padding:16px;margin:16px 0;border:1px solid #506070;border-radius:8px}img{max-width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}.passed{color:#73e6ab}.failed,.error{color:#ff9c9c}</style><h1>${escape(report.name)}</h1><p class="${escape(report.status)}">${escape(report.status)} · ${escape(report.started_at)}</p>${report.steps.map((s, i) => `<article><h2>${i + 1}. ${escape(s.case)} · ${escape(s.method)} ${escape(s.action)}</h2><p class="${escape(s.status)}">${escape(s.status)} · ${escape(s.duration_ms)}ms · tab ${escape(s.tab_id)}</p>${s.batch ? `<pre>${escape(JSON.stringify(s.batch, null, 2))}</pre>` : ''}${s.assertion ? `<pre>${escape(JSON.stringify(s.assertion, null, 2))}</pre>` : ''}${s.error ? `<pre>${escape(s.error.message)}</pre>` : ''}${s.screenshot ? `<img src="${escape(s.screenshot)}" alt="Failure evidence">` : ''}${s.diagnostics ? `<details><summary>Diagnostics</summary><pre>${escape(JSON.stringify(s.diagnostics, null, 2))}</pre></details>` : ''}</article>`).join('')}<details><summary>Execution details</summary><pre>${escape(JSON.stringify({ cleanup: report.cleanup, diagnostics: report.diagnostics, reason: report.reason }, null, 2))}</pre></details></html>`;
}
