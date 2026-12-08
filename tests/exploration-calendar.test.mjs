import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `exploration-calendar-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'exploration.mjs');
await build({ entryPoints: ['src/main/exploration.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { snapshotKey, possibleActions } = await import(pathToFileURL(bundle).href);

const cell = (text, box) => ({ id: 1, text, description: text, resource: text, kind: 'Button', box, clickable: true, enabled: true });

test('different calendar days collapse to one page state', () => {
  const a = snapshotKey({ nodes: [cell('12月17日 星期四', [10, 10, 20, 20]), cell('标题', [0, 0, 100, 10])] });
  const b = snapshotKey({ nodes: [cell('12月25日 星期五', [10, 10, 20, 20]), cell('标题', [0, 0, 100, 10])] });
  assert.equal(a, b, 'tapping a different day must not create a new page state');
});

test('month-title button is not mistaken for a day cell', () => {
  const a = snapshotKey({ nodes: [cell('2026年10月5日', [10, 10, 20, 20])] });
  const b = snapshotKey({ nodes: [cell('2026年11月12日', [10, 10, 20, 20])] });
  assert.equal(a, b, 'dated month titles should also normalize');
});

test('day cells collapse into a single choose-date action', () => {
  const snapshot = { nodes: [
    cell('12月17日 星期四', [10, 10, 20, 20]),
    cell('12月18日 星期五', [20, 10, 30, 20]),
    cell('12月19日 星期六', [30, 10, 40, 20]),
  ] };
  const actions = possibleActions(snapshot);
  const taps = actions.filter(action => action.type === 'tap');
  assert.equal(taps.length, 1, 'all day cells become one tap action');
  assert.equal(taps[0].label, '选择日期');
});

test('destructive controls are excluded from exploration', () => {
  const snapshot = { nodes: [
    cell('恢复初始测试数据', [0, 0, 10, 10]),
    cell('删除全部记录', [10, 0, 20, 10]),
    cell('退出登录', [20, 0, 30, 10]),
    cell('保存', [30, 0, 40, 10]),
  ] };
  const actions = possibleActions(snapshot).filter(action => action.type === 'tap');
  assert.equal(actions.some(action => action.label.includes('恢复初始')), false);
  assert.equal(actions.some(action => action.label.includes('删除全部')), false);
  assert.equal(actions.some(action => action.label.includes('退出登录')), false);
  assert.equal(actions.some(action => action.label === '保存'), true);
});

test('unrelated buttons remain explorable', () => {
  const snapshot = { nodes: [cell('新建计划', [0, 0, 10, 10]), cell('保存计划', [10, 0, 20, 10])] };
  const labels = possibleActions(snapshot).map(action => action.label);
  assert.ok(labels.includes('新建计划'));
  assert.ok(labels.includes('保存计划'));
});
