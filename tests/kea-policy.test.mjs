import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
const directory = fs.mkdtempSync(path.resolve('.test-data', 'policy-'));
async function load(name) {
  const file = path.join(directory, name + '.mjs');
  await build({ entryPoints: ['src/main/' + name + '.ts'], outfile: file, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  return import(pathToFileURL(file).href);
}
const { DoubleSarsa, learningRate, reusePrior, probabilityOfNewTargets } = await load('double-sarsa');
const { RuleScheduler } = await load('rule-scheduler');
const { parseRules, executeExploreAction } = await load('stability-engine');

test('Double SARSA matches hand-calculated multi-step returns and bootstraps from the other table', () => {
  // Constant RNG updates Q1; Q2 stays zero. alpha=.5, gamma=.8.
  const policy = new DoubleSarsa(() => .1);
  policy.record('a', 1); policy.advance('b', 1);
  assert.equal(policy.value('a', 1), .5); assert.equal(policy.value('a', 2), 0);
  policy.record('b', 2); policy.advance('c', 2);
  assert.equal(policy.value('b', 1), 1);
  assert.equal(policy.value('a', 1), 1.55); // .5 + .5 * ((1+.8*2)-.5)
  // A separate deterministic sequence updates Q2 for b and uses Q1(a)=.5.
  let calls = 0; const alternating = new DoubleSarsa(() => ++calls === 1 ? .1 : .9);
  alternating.record('a', 1); alternating.advance('b', 1);
  alternating.record('b', 2); alternating.advance('a', 2);
  assert.equal(alternating.value('b', 2), 1.2); // .5 * (2+.8*.5)
  assert.equal(alternating.value('a', 2), 1.46); // .5 * (1+.8*(2+.8*.5))
});
test('episode boundaries prevent scripted/relaunch transitions from joining SARSA histories', () => {
  const policy = new DoubleSarsa(() => .1);
  policy.record('a', 2); policy.boundary(1); assert.equal(policy.value('a', 1), 1);
  policy.record('b', 10); policy.advance('c', 2);
  assert.equal(policy.value('a', 1), 1); assert.equal(policy.value('b', 1), 5);
  assert.equal(learningRate(0), .5); assert.equal(learningRate(20001), .4); assert.equal(learningRate(999999), .25);
  assert(reusePrior({ home: 10 }, 'home', 1) < reusePrior({ home: 5, deeper: 5 }, 'home', 1));
  assert.equal(probabilityOfNewTargets({ home: 3, deeper: 1 }, new Set(['home'])), .25);
});
const stats = names => names.map(name => ({ name, preconditions: 0, executed: 0, passes: 0, fails: 0, errors: 0, skipped: 0 }));
const snapshot = { nodes: [{ text: 'Home', description: 'Heading', resource: 'root' }] };
test('WDA input exploration validates focused element before clearing and typing; long press includes a hold', async () => {
  const calls = [];
  let kind = 'XCUIElementTypeTextField';
  const client = { session: async (route, method, body) => {
    calls.push({ route, method, body });
    if (route === '/window/size') return { width: 390, height: 844 };
    if (route === '/element/active') return { ELEMENT: 'field' };
    if (route.endsWith('/attribute/type')) return kind;
  } };
  const action = { id: 'input', type: 'input', text: '测试', label: 'Account', kind, box: [100, 100, 900, 200] };
  await executeExploreAction(client, action);
  assert.deepEqual(calls.at(-1), { route: '/element/field/value', method: 'POST', body: { value: ['测', '试'] } });
  calls.length = 0; kind = 'XCUIElementTypeButton';
  await assert.rejects(executeExploreAction(client, action), /焦点/); assert(!calls.some(call => call.route.endsWith('/clear')));
  calls.length = 0; await executeExploreAction(client, { ...action, type: 'longPress' });
  assert(calls.at(-1).body.actions[0].actions.some(event => event.type === 'pause' && event.duration === 800));
});
test('Kea2 scheduling uses a shared probability threshold, AND preconditions and max tries', () => {
  const rules = parseRules(JSON.stringify([
    { name: 'low', when: ['Home', 'root'], probability: .2, actions: [], expect: [{ label: 'Home', present: true }] },
    { name: 'high', probability: .8, actions: [], expect: [{ label: 'Home', present: true }] },
    { name: 'limited', maxTries: 1, actions: [], expect: [{ label: 'Home', present: true }] },
    { name: 'missing', when: ['Home', 'Absent'], actions: [], expect: [{ label: 'Home', present: true }] },
  ]));
  const scheduler = new RuleScheduler(7), statistics = stats(rules.map(rule => rule.name)); statistics[2].executed = 1;
  for (let i = 0; i < 100; i++) {
    const eligible = scheduler.candidates(rules, statistics, snapshot);
    if (eligible.includes(0)) assert(eligible.includes(1), 'shared threshold must retain higher probability rule');
    assert(!eligible.includes(2)); assert(!eligible.includes(3));
  }
  assert.equal(statistics[0].preconditions, 100); assert.equal(statistics[3].preconditions, 0);
  for (const value of [0, 1.1, '1']) assert.throws(() => parseRules(JSON.stringify([{ ...rules[0], probability: value }])));
  assert.throws(() => parseRules(JSON.stringify([{ ...rules[0], maxTries: 0 }])));
});
