// TypeScript adaptation of Fastbot3 DoubleSarsaAgent::updateQValues,
// calculateAlphaByVisitCount, selectActionByQValue and ReuseDecisionTuning.
// Author of upstream implementation: Zhao Zhang.
// Source: 177807df60a8281921435462fe7b98910ad5fcfc (pinned by Kea2).
// Copyright (c) 2020-2022 Bytedance Inc. See third_party/fastbot3/LICENSE.
export const SARSA = { gamma: .8, steps: 5, minAlpha: .25, temperature: .1 } as const;
export function learningRate(visits: number) {
  return Math.max(SARSA.minAlpha, .5 - [20000, 50000, 100000, 250000].filter(limit => visits > limit).length * .1);
}
export function reusePrior(targets: Record<string, number>, current: string, probability: number) {
  const counts = Object.values(targets), total = counts.reduce((a, b) => a + b, 0);
  return probability * Math.exp(-2 * (total ? (targets[current] || 0) / total : 0)) + Math.log1p(counts.length);
}
export function probabilityOfNewTargets(targets: Record<string, number>, visited: ReadonlySet<string>) {
  let total = 0, unvisited = 0;
  for (const [target, count] of Object.entries(targets)) { total += count; if (!visited.has(target)) unvisited += count; }
  return total > 0 ? unvisited / total : 0;
}
export class DoubleSarsa {
  private q1 = new Map<string, number>();
  private q2 = new Map<string, number>();
  private history: { key: string; reward: number }[] = [];
  private pending = false;
  constructor(private random: () => number) {}
  value(key: string, table: 1 | 2) { return (table === 1 ? this.q1 : this.q2).get(key) || 0; }
  choose(keys: string[], penalty: (key: string) => number = () => 0) {
    if (!keys.length) throw new Error('No available action');
    const table = this.random() < .5 ? 1 : 2;
    // Gumbel-max with a single chosen Q table, as in selectActionByQValue.
    return keys.map(key => ({ key, score: (this.value(key, table) - penalty(key)) / SARSA.temperature - Math.log(-Math.log(Math.max(Number.EPSILON, Math.min(1 - Number.EPSILON, this.random())))) }))
      .sort((a, b) => b.score - a.score)[0].key;
  }
  record(key: string, reward: number) {
    if (!Number.isFinite(reward)) throw new Error('Non-finite exploration reward');
    this.history.push({ key, reward });
    if (this.history.length > SARSA.steps) this.history.shift();
    this.pending = true;
  }
  advance(nextKey: string | undefined, visits: number) {
    if (!this.pending) return;
    const alpha = learningRate(visits);
    for (let i = this.history.length - 1; i >= 0; i--) {
      const table = this.random() < .5 ? this.q1 : this.q2;
      const other = table === this.q1 ? this.q2 : this.q1;
      let value = nextKey ? other.get(nextKey) || 0 : 0;
      for (let j = this.history.length - 1; j >= i; j--) value = this.history[j].reward + SARSA.gamma * value;
      const key = this.history[i].key, previous = table.get(key) || 0;
      table.set(key, previous + alpha * (value - previous));
    }
    this.pending = false;
  }
  // Resets and scripted interactions are episode boundaries, not learned edges.
  boundary(visits: number) { this.advance(undefined, visits); this.history = []; }
  serialize() { return { q1: Object.fromEntries(this.q1), q2: Object.fromEntries(this.q2) }; }
}
