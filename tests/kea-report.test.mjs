import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
fs.mkdirSync('.test-data', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.test-data', 'report-'));
const file = path.join(root, 'report.mjs');
await build({ entryPoints: ['src/main/kea-report.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { renderKeaReport } = await import(pathToFileURL(file).href);

test('official Kea2 template preserves data semantics, distinct rule counts, error grouping and screenshot-off failures', () => {
  const rules = Array.from({ length: 16 }, (_, i) => ({ name: i === 0 ? 'quoted "rule" <script>fixture</script>' : `Rule ${String(i).padStart(2, '0')}`, kind: i >= 12 ? 'invariant' : 'property', preconditions: 20, executed: i >= 10 && i < 12 ? 0 : 5, passes: 5, fails: i === 0 ? 3 : i === 12 ? 2 : 0, errors: i === 0 ? 1 : 0, skipped: 0 }));
  rules[0].passes = 1; rules[12].passes = 3; rules[10].passes = rules[11].passes = 0;
  const summary = { id: 'report-fixture', packageName: 'com.example.report', deviceId: 'protocol-fixture', deviceLabel: 'Protocol report fixture; not real iOS', engineVersion: 'WDA report fixture', status: 'completed', startedAt: '2026-11-27T01:00:00Z', finishedAt: '2026-11-27T01:01:00Z', steps: 20, crashCount: 0, anrCount: 0, ruleExecutions: 70, ruleFailures: 5, ruleErrors: 1, options: { minutes: 1, throttleMs: 50, maxEvents: 20, monitorPerformance: false, seed: 42, takeScreenshots: false } };
  const graph = { seed: 42, states: Array.from({ length: 15 }, (_, i) => ({ id: `state-${i}`, title: `Page ${i}`, visits: i + 1, actions: [] })), transitions: [] };
  let sequence = 0;
  const events = [];
  for (let i = 0; i < 20; i++) {
    events.push({ sequence: ++sequence, at: summary.startedAt, step: i + 1, type: 'explore', title: 'Explore fixture', outcome: 'observed', states: Math.min(i + 1, 15), controls: i + 1 });
    if (i < 10) events.push({ sequence: ++sequence, at: summary.startedAt, step: i + 1, type: 'rule', title: `规则开始：${rules[i].name}`, ruleName: rules[i].name, outcome: 'observed' });
    if (i < 3) events.push({ sequence: ++sequence, at: summary.startedAt, step: i + 1, type: 'rule', title: `规则失败：${rules[0].name}`, ruleName: rules[0].name, startSequence: sequence - 1, outcome: 'failed', detail: 'Repeated assertion failure' });
    if (i === 3) events.push({ sequence: ++sequence, at: summary.startedAt, step: i + 1, type: 'rule', title: `规则错误：${rules[0].name}`, ruleName: rules[0].name, outcome: 'error', detail: 'A different execution error' });
  }
  const off = path.join(root, 'off'); fs.mkdirSync(off);
  renderKeaReport(off, summary, graph, rules, events);
  const html = fs.readFileSync(path.join(off, 'index.html'), 'utf8');
  assert(html.includes('本次未开启逐步截图')); assert(html.includes('property-violation-row')); assert(html.includes('View 2 Errors')); assert(html.includes('3 occurrences'));
  assert(html.includes('10/12'), 'business property count excludes invariants and untriggered properties');
  assert(html.includes('No unexpected app exit or WDA timeout events recorded'), 'empty Python collections must keep their false semantics after the Nunjucks port');
  assert(!html.includes('<script>fixture</script>')); assert(!html.includes('cdn.jsdelivr')); assert(!html.includes('class="screenshot-img"'));
  const data = JSON.parse(html.match(/var propertyExecutionData = (.*);/)[1]);
  assert.equal(data.at(-1).executedPropertiesCount, 10);
  const on = path.join(root, 'on'); fs.mkdirSync(on); fs.mkdirSync(path.join(on, 'screenshots'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jS1kAAAAASUVORK5CYII=', 'base64');
  fs.writeFileSync(path.join(on, 'screenshots/fixture.png'), png);
  const imageEvents = events.map(event => ({ ...event, screenshot: 'screenshots/fixture.png' }));
  imageEvents.push({ ...events[0], sequence: 10000, phase: 'before', screenshot: 'screenshots/fixture.png', screenshotSize: { width: 1, height: 1 }, action: { type: 'tap', box: [100, 200, 300, 400] } });
  renderKeaReport(on, { ...summary, options: { ...summary.options, takeScreenshots: true } }, graph, rules, imageEvents);
  const onHtml = fs.readFileSync(path.join(on, 'index.html'), 'utf8'); assert(onHtml.includes('class="screenshot-img"'));
  assert(onHtml.includes('viewBox="0 0 1 1"')); assert(onHtml.includes('<rect x="0.1" y="0.2"'));
  fs.writeFileSync(path.resolve('.test-data/report-fixture.json'), JSON.stringify({ on, off }));
});
