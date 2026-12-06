import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `stability-loop-report-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'stability-loop.mjs');
await build({ entryPoints: ['src/shared/stability-loop.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { loopNativeReportLabel, loopNativeReportReady } = await import(pathToFileURL(bundle).href);

test('WDA 探索记录可导出探索报告', () => {
  const record = { id: 'a', mode: 'exploration', name: 'WDA 定时探索', deviceId: 'd', packageName: 'com.example', deviceLabel: 'iPhone', startedAt: '', status: 'completed', message: '', results: [], exploration: { id: 'session-1', events: 1, appExits: 0, timeouts: 0, ruleFailures: 0 } };
  assert.equal(loopNativeReportReady(record), true);
  assert.equal(loopNativeReportLabel(record), '探索报告');
});

test('录制脚本回放没有独立原生报告', () => {
  const record = { id: 'b', mode: 'script', name: '登录', deviceId: 'd', packageName: 'com.example', deviceLabel: 'iPhone', startedAt: '', status: 'completed', message: '', results: [] };
  assert.equal(loopNativeReportReady(record), false);
  assert.equal(loopNativeReportLabel(record), 'Midscene 报告');
});
