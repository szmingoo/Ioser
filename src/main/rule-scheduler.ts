// Adapted from Kea2 keaUtils.py:getCheckableProperties and KeaTestRunner.run,
// commit a294f566527aacf629a0793c53e70fb020824d0e. See third_party/kea2-core/LICENSE.
import type { StabilityRule } from './stability-engine';
import type { UiSnapshot } from './ios-ui';
import type { RuleStatistics } from './stability-report';

export function snapshotContains(snapshot: UiSnapshot, label: string) {
  return snapshot.nodes.some(node => [node.text, node.description, node.resource].includes(label));
}
export function preconditionsSatisfied(rule: StabilityRule, snapshot: UiSnapshot) {
  return (Array.isArray(rule.when) ? rule.when : rule.when ? [rule.when] : []).every(label => snapshotContains(snapshot, label));
}

export class RuleScheduler {
  private randomState: number;
  constructor(seed: number) { this.randomState = (seed ^ 0x4b454132) >>> 0; }
  private random() {
    this.randomState = (this.randomState + 0x6D2B79F5) >>> 0;
    let v = this.randomState; v = Math.imul(v ^ v >>> 15, v | 1); v ^= v + Math.imul(v ^ v >>> 7, v | 61);
    return ((v ^ v >>> 14) >>> 0) / 4294967296;
  }
  // All preconditions share an immutable hierarchy, and a single random
  // threshold is applied to all eligible properties, exactly as in Kea2.
  candidates(rules: StabilityRule[], stats: RuleStatistics[], snapshot: UiSnapshot) {
    const satisfied: number[] = [];
    for (const [index, rule] of rules.entries()) {
      if (!preconditionsSatisfied(rule, snapshot)) { stats[index].skipped++; continue; }
      stats[index].preconditions++;
      if (rule.kind !== 'invariant') satisfied.push(index);
    }
    const threshold = this.random();
    return satisfied.filter(index => (rules[index].probability ?? 1) >= threshold && stats[index].executed < (rules[index].maxTries ?? Infinity));
  }
  choose(candidates: number[]) { return candidates.length ? candidates[Math.floor(this.random() * candidates.length)] : undefined; }
}
