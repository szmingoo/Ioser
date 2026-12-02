import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
fs.mkdirSync('.test-data', { recursive: true });
const directory = fs.mkdtempSync(path.resolve('.test-data', 'exploration-'));
const file = path.join(directory, 'exploration.mjs');
await build({ entryPoints: ['src/main/exploration.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { ExplorationGraph, snapshotKey, possibleActions } = await import(pathToFileURL(file).href);

function screen(name, buttons) {
  return { nodes: [
    { id: 0, kind: 'XCUIElementTypeStaticText', text: name, description: name, resource: 'heading', box: [0, 0, 1000, 100], clickable: false },
    ...buttons.map((label, i) => ({ id: i + 1, kind: 'XCUIElementTypeButton', text: label, description: label, resource: label, box: [50, 120 + i * 60, 950, 170 + i * 60], clickable: true, enabled: true })),
  ] };
}
test('clock changes and editable values do not inflate state counts; different buttons remain distinct', () => {
  const first = screen('12:30', ['One', 'Two']);
  first.nodes.push({ id: 4, kind: 'XCUIElementTypeTextField', text: 'a', description: 'Account', resource: 'account', box: [0, 700, 1000, 780] });
  const second = structuredClone(first); second.nodes[0].text = '12:31'; second.nodes[0].description = '12:31'; second.nodes.at(-1).text = 'another';
  assert.equal(snapshotKey(first), snapshotKey(second));
  second.nodes[1].description = second.nodes[1].text = 'Different';
  assert.notEqual(snapshotKey(first), snapshotKey(second));
  first.nodes[1].enabled = false;
  assert(!possibleActions(first).some(action => action.type === 'tap' && action.label === 'One'));
});
test('every visible untried action is attempted before repetition, with deterministic tie breaks', () => {
  const snapshot = screen('Home', ['A', 'B', 'C']);
  const sequences = [];
  for (let run = 0; run < 2; run++) {
    const graph = new ExplorationGraph(42); const current = graph.observe(snapshot), chosen = [];
    for (let i = 0; i < current.actions.length; i++) { const decision = graph.choose(current); chosen.push(decision.action.id); graph.record(current, decision.action, current); }
    assert.equal(new Set(chosen).size, current.actions.length); sequences.push(chosen);
  }
  assert.deepEqual(sequences[0], sequences[1]);
});
test('frontier navigation returns a valid first hop instead of replaying a stale long route', () => {
  const graph = new ExplorationGraph(9), a = graph.observe(screen('A', ['toB'])), b = graph.observe(screen('B', ['deeper']));
  const go = a.actions.find(action => action.type === 'tap');
  for (const action of a.actions) graph.record(a, action, action.id === go.id ? b : a);
  const decision = graph.choose(a);
  assert.equal(decision.action.id, go.id); assert.match(decision.reason, /未探索路径/);
});
test('repeated static loops trigger bounded recovery and state budgets are explicit', () => {
  const graph = new ExplorationGraph(1, 1); const a = graph.observe(screen('A', ['tap']));
  for (let i = 0; i < 12; i++) graph.record(a, graph.choose(a).action, a);
  assert(graph.needsRecovery()); graph.recovered(); assert(!graph.needsRecovery());
  graph.observe(screen('B', ['back'])); assert(graph.stats().graphLimited); assert.equal(graph.stats().stateCount, 1);
});
test('failed actions are penalized, nested horizontal scroll regions are represented', () => {
  const snapshot = screen('Carousel', ['Next']); snapshot.scrollAreas = [[20, 100, 980, 400], [20, 450, 980, 900]];
  const graph = new ExplorationGraph(7), observed = graph.observe(snapshot);
  assert.equal(observed.actions.filter(action => action.type === 'swipe').length, 8);
  const action = observed.actions[0]; graph.record(observed, action, undefined, true);
  const saved = graph.serialize().states[0].actions.find(record => record.action.id === action.id);
  assert.equal(saved.failures, 1); assert.equal(saved.attempts, 1); assert.equal(saved.reward, -1);
});

test('historical reuse counts survive round trips without turning old visits into current-run coverage', () => {
  const first = new ExplorationGraph(42), a = first.observe(screen('Home', ['Open']));
  first.record(a, a.actions[0], a);
  const model = first.serializeReuse(), second = new ExplorationGraph(43);
  second.importReuse(JSON.parse(JSON.stringify(model)));
  assert.equal(second.stats().stateCount, 0);
  const current = second.observe(screen('Home', ['Open']));
  assert.notEqual(second.choose(current).action.id, a.actions[0].id, 'new model actions should precede the historical action');
  assert.equal(second.serialize().states[0].actions[0].attempts, 0);
  assert.equal(second.serialize().states[0].actions[0].targets[a.id], 1);
  assert.throws(() => second.importReuse({ version: 1, entries: [['bad', {}]] }));
  assert.deepEqual(second.serializeReuse(), model, 'malformed load must not destroy the valid model');
});

test('editable inputs and long press are explored, without creating new action IDs from typed values', () => {
  const snapshot = screen('Form', []);
  snapshot.nodes.push({ id: 1, kind: 'XCUIElementTypeTextField', text: 'initial', description: '', resource: 'input', clickable: true, enabled: true, box: [50, 100, 950, 160] });
  snapshot.nodes.push({ id: 2, kind: 'XCUIElementTypeCell', text: 'Item', description: 'Item', resource: 'cell', clickable: true, enabled: true, box: [50, 200, 950, 260] });
  const first = possibleActions(snapshot);
  assert.equal(first.filter(action => action.type === 'input').length, 3); assert(first.some(action => action.type === 'longPress'));
  snapshot.nodes[1].text = 'typed text'; assert.deepEqual(possibleActions(snapshot).map(action => action.id), first.map(action => action.id));
});

test('frontier routing considers less frequent outcomes of a stochastic action', () => {
  const graph = new ExplorationGraph(1), a = graph.observe(screen('A', ['go'])), b = graph.observe(screen('B', [])), c = graph.observe(screen('C', ['unexplored']));
  const go = a.actions.find(action => action.type === 'tap');
  for (const action of a.actions) graph.record(a, action, a);
  for (const action of b.actions) graph.record(b, action, b);
  for (let i = 0; i < 10; i++) graph.record(a, go, b);
  graph.record(a, go, c);
  const choice = graph.choose(a); assert.equal(choice.action.id, go.id); assert.match(choice.reason, /未探索路径/);
});

test('synthetic branching/cyclic benchmark explores all fixture states and beats random in aggregate', () => {
  // This validates strategy on a known state machine, not real iOS app coverage.
  const root = screen('Hub', ['A', 'B', 'C', 'D', 'noop1', 'noop2', 'noop3', 'noop4']);
  const snapshots = { Hub: root };
  for (const name of ['A', 'B', 'C', 'D']) { snapshots[name] = screen(name, ['Deep', 'Back']); snapshots[name + '2'] = screen(name + '2', ['Back']); }
  const next = (current, action) => {
    if (action.type !== 'tap') return current;
    if (current === 'Hub') return snapshots[action.label] ? action.label : current;
    if (action.label === 'Back') return current.endsWith('2') ? current[0] : 'Hub';
    return current.endsWith('2') ? current : current + '2';
  };
  let guidedTotal = 0, randomTotal = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const graph = new ExplorationGraph(seed); let current = 'Hub';
    for (let step = 0; step < 160; step++) {
      const before = graph.observe(snapshots[current]), { action } = graph.choose(before); current = next(current, action);
      graph.record(before, action, graph.observe(snapshots[current]));
    }
    guidedTotal += graph.stats().stateCount;
    let randomState = seed; const random = () => { randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0; return randomState / 4294967296; };
    current = 'Hub'; const seen = new Set([current]);
    for (let step = 0; step < 160; step++) { const choices = possibleActions(snapshots[current]); current = next(current, choices[Math.floor(random() * choices.length)]); seen.add(current); }
    randomTotal += seen.size;
  }
  assert.equal(guidedTotal, 9 * 30, `fixture coverage: ${guidedTotal}/270`);
  assert(guidedTotal > randomTotal, `guided=${guidedTotal}, random=${randomTotal}`);
});
