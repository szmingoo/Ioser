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
const { snapshotKey, possibleActions, ExplorationGraph } = await import(pathToFileURL(bundle).href);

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

const calendarDays = () => Array.from({ length: 35 }, (_, index) => cell(`12月${index + 1}日`, [10 + index % 7 * 20, 40 + Math.floor(index / 7) * 20, 30 + index % 7 * 20, 60 + Math.floor(index / 7) * 20]));

const calendarSheet = { nodes: [
  cell('2026年12月7日', [300, 10, 400, 25]),
  cell('‹', [280, 15, 295, 25]),
  cell('›', [405, 15, 420, 25]),
  cell('取消', [10, 10, 60, 25]),
  cell('确定', [360, 200, 420, 225]),
  cell('关闭弹出式窗口', [0, 0, 430, 932]),
  ...calendarDays(),
], scrollAreas: [[174, 504, 921, 861]] };

test('month title and navigation arrows are hidden on a calendar sheet', () => {
  const taps = possibleActions(calendarSheet).filter(action => action.type === 'tap');
  assert.equal(taps.some(action => action.label.includes('2026年')), false, 'month title must not be tappable');
  assert.equal(taps.some(action => action.label === '‹' || action.label === '›'), false, 'month arrows must not be tappable');
  assert.equal(taps.filter(action => action.kind === 'DateCell').length, 1, 'one collapsed date action remains');
  assert.equal(taps.some(action => action.label === '取消'), true, 'exit control remains');
  assert.equal(taps.some(action => action.label === '确定'), true, 'submit control remains');
});

test('popover dismiss remains explorable so the calendar can be closed', () => {
  const taps = possibleActions(calendarSheet).filter(action => action.type === 'tap');
  assert.ok(taps.some(action => action.label.includes('关闭弹出式窗口')), 'dismiss control must remain');
});

test('calendar sheet generates no swipe actions', () => {
  const swipes = possibleActions(calendarSheet).filter(action => action.type === 'swipe');
  assert.equal(swipes.length, 0, 'swiping a UIDatePicker only pages the month/year');
});

test('non-calendar scroll areas still generate swipes', () => {
  const snapshot = { nodes: [cell('新建计划', [0, 0, 10, 10])], scrollAreas: [[0, 0, 1000, 1000]] };
  const swipes = possibleActions(snapshot).filter(action => action.type === 'swipe');
  assert.equal(swipes.length, 4, 'regular pages keep all four scroll directions');
});

test('date control is offered at most once per exploration session', () => {
  const graph = new ExplorationGraph(1);
  const snapshot = { nodes: [cell('12月17日 星期四', [10, 10, 20, 20]), cell('保存', [30, 10, 40, 20])] };
  const before = graph.observe(snapshot);
  const dateAction = before.actions.find(action => action.kind === 'DateCell');
  assert.ok(dateAction, 'date action available before use');
  const after = graph.observe({ nodes: [cell('12月18日 星期五', [10, 10, 20, 20]), cell('保存', [30, 10, 40, 20])] });
  graph.record(before, dateAction, after);
  const later = graph.observe(snapshot);
  assert.equal(later.actions.some(action => action.kind === 'DateCell'), false, 'date action hidden after one successful tap');
  assert.equal(later.actions.some(action => action.label === '保存'), true, 'other actions remain available');
});

test('tapping the date picker also consumes the single date interaction', () => {
  const graph = new ExplorationGraph(1);
  const picker = { ...cell('plan.date', [251, 427, 391, 462]), kind: 'XCUIElementTypeDatePicker' };
  const snapshot = { nodes: [picker, cell('保存', [30, 10, 40, 20])] };
  const before = graph.observe(snapshot);
  const pickerAction = before.actions.find(action => action.kind === 'XCUIElementTypeDatePicker');
  assert.ok(pickerAction, 'picker action available before use');
  graph.record(before, pickerAction, graph.observe(snapshot));
  const later = graph.observe(snapshot);
  assert.equal(later.actions.some(action => /DatePicker|DateCell/.test(action.kind)), false, 'date picker hidden after one successful tap');
  assert.equal(later.actions.some(action => action.label === '保存'), true, 'other actions remain available');
});
