import type { StabilitySummary } from '../shared/types';
import type { RuleStatistics, TraceEvent } from './stability-report';

// Replay acknowledged evidence after an abrupt exit; planned screenshot events
// must not increment the number of operations actually sent to WDA.
export function restoreEvidence(summary: StabilitySummary, rules: RuleStatistics[], events: Iterable<TraceEvent>) {
  const stats = new Map(rules.map(rule => [rule.name, { executed: new Set<string>(), finished: new Set<string>(), passes: 0, fails: 0, errors: 0, interrupted: 0 }]));
  let exits = 0, recoveries = 0, foregroundRecoveries = 0;
  const crudSteps = new Set(summary.crudSteps);
  for (const event of events) {
    if (event.type === 'explore' && ['sent', 'observed'].includes(event.outcome)) summary.steps = Math.max(summary.steps, event.step);
    if (event.type === 'app-exit') exits++;
    if (event.type === 'recovery') recoveries++;
    if (event.type === 'guard' && event.outcome === 'recovered') foregroundRecoveries++;
    if (event.crudStep && event.outcome === 'passed') crudSteps.add(event.crudStep);
    if (event.phase !== 'before') {
      summary.stateCount = Math.max(summary.stateCount || 0, event.states || 0);
      summary.transitionCount = Math.max(summary.transitionCount || 0, event.transitions || 0);
    }
    const name = event.ruleName || (/^规则(?:开始|通过|失败|错误|中断)：/.test(event.title) ? event.title.replace(/^规则(?:开始|通过|失败|错误|中断)：/, '') : undefined);
    const current = name && stats.get(name);
    if (event.type !== 'rule' || !current) continue;
    const key = event.executionId || `legacy-${event.sequence}`;
    if (event.title.startsWith('规则开始：')) current.executed.add(key);
    if (['passed', 'failed', 'error', 'interrupted'].includes(event.outcome)) {
      current.finished.add(key);
      if (event.executionId) current.executed.add(key);
      if (event.outcome === 'passed') current.passes++;
      else if (event.outcome === 'failed') current.fails++;
      else if (event.outcome === 'error') current.errors++;
      else current.interrupted++;
    }
  }
  for (const rule of rules) {
    const recovered = stats.get(rule.name)!;
    rule.executed = Math.max(rule.executed, recovered.executed.size, recovered.passes + recovered.fails + recovered.errors + recovered.interrupted);
    rule.preconditions = Math.max(rule.preconditions, rule.executed);
    rule.passes = Math.max(rule.passes, recovered.passes); rule.fails = Math.max(rule.fails, recovered.fails); rule.errors = Math.max(rule.errors, recovered.errors);
    rule.interrupted = Math.max(rule.interrupted || 0, recovered.interrupted + [...recovered.executed].filter(key => !recovered.finished.has(key)).length);
  }
  summary.crashCount = Math.max(summary.crashCount, exits); summary.recoveryCount = Math.max(summary.recoveryCount || 0, recoveries);
  if (foregroundRecoveries) summary.foregroundRecoveries = Math.max(summary.foregroundRecoveries || 0, foregroundRecoveries);
  if (crudSteps.size) summary.crudSteps = [...crudSteps];
  summary.ruleExecutions = Math.max(summary.ruleExecutions, rules.reduce((sum, rule) => sum + rule.executed, 0));
  summary.ruleFailures = Math.max(summary.ruleFailures, rules.reduce((sum, rule) => sum + rule.fails, 0));
  summary.ruleErrors = Math.max(summary.ruleErrors, rules.reduce((sum, rule) => sum + rule.errors, 0));
}
