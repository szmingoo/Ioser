import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
fs.mkdirSync('.test-data', { recursive: true });
const root = fs.mkdtempSync(path.resolve('.test-data', 'parity-'));
async function load(name) {
  const file = path.join(root, name + '.mjs');
  await build({ entryPoints: ['src/main/' + name + '.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  return import(pathToFileURL(file).href);
}
const { parseProcessMetrics, performancePoint } = await load('performance-probe');
const { PerformanceMonitor } = await load('performance');
const { StabilityRunner } = await load('stability');
const { logTail, readTrace } = await load('stability-report');
const { ensureDatabaseEnvironment } = await import('../scripts/setup-db.mjs');
const processes = [{ pid: 44, startedAt: 'Fri Nov 27 09:00:00 2026', cpuMs: 10000000, rssKb: 2048 }];
const reading = (at, cpuMs = 10000000) => ({ at, processes: [{ ...processes[0], cpuMs }], rssKb: 2048, totalMemoryKb: 8192, processCount: 1, cpuCount: 4 });
const device = { id: '8818a1aa-1234-4567-abcd-0123456789ab', label: 'protocol fixture', state: 'device' };
async function until(predicate) { const deadline = Date.now() + 2000; while (!predicate()) { assert(Date.now() < deadline); await delay(5); } }

test('database setup retains existing environment values and the generated password across repeated setup', () => {
  const file = path.join(root, 'fixture.env'); fs.writeFileSync(file, 'EXISTING_SETTING=keep');
  ensureDatabaseEnvironment(file); const first = fs.readFileSync(file, 'utf8');
  assert(first.startsWith('EXISTING_SETTING=keep\n')); assert.match(first, /IOSER_DB_PASSWORD=[a-f\d]{48}/);
  ensureDatabaseEnvironment(file); assert.equal(fs.readFileSync(file, 'utf8'), first);
  fs.writeFileSync(file, 'IOSER_DB_PASSWORD=\n'); assert.throws(() => ensureDatabaseEnvironment(file), /不能为空/);
});

test('iOS CPU preserves Androider interval semantics, first-sample baseline and restart/process-change handling', () => {
  const parsed = parseProcessMetrics('44 166:40.00 2048 Fri Nov 27 09:00:00 2026\n45 0:01.20 1024 Fri Nov 27 09:00:01 2026\n');
  assert.equal(parsed.rssKb, 3072); assert.equal(parsed.processes[0].cpuMs, 10000000); assert.equal(parsed.processes[1].cpuMs, 1200);
  const before = reading(1000), after = reading(3000, 10000800);
  assert.equal(performancePoint(before, undefined, 1000).cpuPercent, null);
  assert.equal(performancePoint(after, before, 1000).cpuPercent, 10, '800ms / 2000ms / 4 cores');
  assert.equal(performancePoint({ ...after, processes: [{ ...after.processes[0], startedAt: 'restarted' }] }, before, 1000).cpuPercent, null);
  assert.equal(performancePoint({ ...after, incomplete: true }, before, 1000).cpuPercent, null);
  assert.equal(performancePoint({ ...after, processes: [...after.processes, { ...after.processes[0], pid: 45 }] }, before, 1000).cpuPercent, null);
  assert.equal(performancePoint({ ...after, processes: [], processCount: 0, rssKb: 0 }, before, 1000).cpuPercent, 0);
  assert.throws(() => parseProcessMetrics('44 invalid 2048 Fri Nov 27 09:00:00 2026'));
});

test('performance Stop discards a late in-flight reading and reload preserves the exact stored curve', async () => {
  const directory = path.join(root, 'performance-data'); let count = 0, release, signal;
  const monitor = new PerformanceMonitor(directory, directory, () => {}, async (_path, _id, _bundle, pendingSignal) => {
    if (++count === 1) return reading(1000);
    signal = pendingSignal;
    return new Promise(resolve => { release = () => resolve(reading(3000, 10000800)); });
  }, 5);
  try {
    const session = monitor.start(device, 'com.example.fixture'); await until(() => release);
    const stopped = monitor.stop(session.id); assert(signal.aborted); assert.equal(stopped.samples.length, 1); assert.equal(stopped.cpuMethod, 'interval');
    release(); await delay(20); assert.equal(monitor.read(session.id).samples.length, 1);
    const restored = new PerformanceMonitor(directory, directory, () => {}); assert.deepEqual(restored.read(session.id), stopped);
  } finally { monitor.stopActive(); }
});

test('stability recovers acknowledged steps and unfinished rules, strips broadcast scripts, and repairs missing reports', () => {
  const directory = path.join(root, 'stability-data'), id = randomUUID(), folder = path.join(directory, 'stability', id); fs.mkdirSync(folder, { recursive: true });
  const script = JSON.stringify([{ name: 'pending rule', actions: [], expect: [{ label: 'Home', present: true }] }]);
  const summary = { id, deviceId: device.id, deviceLabel: device.label, packageName: 'com.example.fixture', options: { minutes: 1, throttleMs: 50, maxEvents: 10, monitorPerformance: false, takeScreenshots: false, script: { name: 'rules.json', content: script } }, status: 'running', startedAt: new Date().toISOString(), engineVersion: 'WDA fixture', steps: 0, crashCount: 0, anrCount: 0, ruleExecutions: 0, ruleFailures: 0, ruleErrors: 0, reportReady: false, nativeReportReady: false };
  fs.writeFileSync(path.join(folder, 'session.json'), JSON.stringify(summary));
  fs.writeFileSync(path.join(folder, 'rules-statistics.json'), JSON.stringify([{ name: 'pending rule', kind: 'property', preconditions: 0, executed: 0, passes: 0, fails: 0, errors: 0, skipped: 0, interrupted: 0 }]));
  fs.writeFileSync(path.join(folder, 'steps.jsonl'), [
    { sequence: 1, step: 99, type: 'observe', phase: 'before', title: 'planned only', outcome: 'observed' },
    { sequence: 2, step: 4, type: 'explore', title: 'acknowledged', outcome: 'sent', states: 2 },
    { sequence: 3, step: 4, type: 'rule', title: '规则开始：pending rule', outcome: 'observed', ruleName: 'pending rule', executionId: 'pending' },
    { sequence: 4, step: 4, type: 'app-exit', title: 'exit', outcome: 'observed' },
  ].map(event => JSON.stringify({ ...event, at: summary.startedAt })).join('\n') + '\n{"sequence":5');
  fs.writeFileSync(path.join(folder, 'events.log'), 'old log\n'.repeat(100000) + 'latest log\n');
  const runner = new StabilityRunner(directory, () => {}), recovered = runner.read(id);
  assert.equal(recovered.status, 'interrupted'); assert.equal(recovered.steps, 4); assert.equal(recovered.crashCount, 1); assert.equal(recovered.ruleExecutions, 1);
  assert.equal(runner.state().sessions[0].options.script.content, ''); assert.equal(recovered.options.script.content, script);
  const stats = JSON.parse(fs.readFileSync(path.join(folder, 'rules-statistics.json'))); assert.equal(stats[0].interrupted, 1); assert.equal(stats[0].passes, 0);
  assert.equal(readTrace(folder).length, 4); assert(recovered.logs.at(-1).includes('latest log')); assert(logTail(path.join(folder, 'events.log')).length <= 256 * 1024);
  fs.unlinkSync(path.join(folder, 'events.html'));
  const reloaded = new StabilityRunner(directory, () => {}); assert(reloaded.read(id).nativeReportReady); assert(fs.existsSync(reloaded.reportFile(id, true)));
  fs.unlinkSync(path.join(folder, 'index.html')); assert(fs.existsSync(reloaded.reportFile(id)));
});
