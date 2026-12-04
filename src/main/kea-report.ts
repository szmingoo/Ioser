import fs from 'node:fs';
import path from 'node:path';
import nunjucks from 'nunjucks';
import { formatExplorationCrud } from '../shared/exploration';
import type { StabilitySummary } from '../shared/types';
import type { GraphData, RuleStatistics, TraceEvent } from './stability-report';
import { exploredControlKey, type ExploreAction } from './exploration';
import { DEFAULT_SWIPE_AREA } from './stability-engine';
import { hasResponsivenessFindings } from '../shared/responsiveness';
import { renderResponsivenessReport } from './responsiveness-report';

let resources = path.resolve('assets', 'reports');
export function configureReportResources(root: string) { resources = root; }
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const json = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const stamp = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const safeImage = (value?: string) => value && /^screenshots\/[\w-]+\.png$/.test(value) ? value : undefined;
const ruleName = (event: TraceEvent) => event.ruleName || event.title.replace(/^规则(?:失败|错误|通过|中断)：/, '');

export function renderKeaReport(directory: string, summary: StabilitySummary, graph: GraphData, rules: RuleStatistics[], events: TraceEvent[]) {
  const environment = new nunjucks.Environment(new nunjucks.FileSystemLoader(resources, { noCache: true }), { autoescape: true });
  const observed = events.filter(event => event.type === 'explore' && event.outcome === 'observed');
  const observedSteps = new Set(observed.map(event => event.step));
  const screenshotEvents = events.filter(event => !(event.type === 'explore' && event.outcome === 'sent' && observedSteps.has(event.step)));
  const screenshots = screenshotEvents.map(event => {
    const action = event.action as ExploreAction | undefined;
    const box = action?.type === 'swipe' ? action.area || DEFAULT_SWIPE_AREA : action?.box;
    const size = event.screenshotSize;
    const marker = event.phase === 'before' && size && size.width > 0 && size.height > 0 && box?.length === 4 && box.every(Number.isFinite) ? {
      viewWidth: size.width, viewHeight: size.height,
      x: box[0] / 1000 * size.width, y: box[1] / 1000 * size.height, width: (box[2] - box[0]) / 1000 * size.width, height: (box[3] - box[1]) / 1000 * size.height,
      color: action?.type === 'swipe' ? '#00a83e' : action?.type === 'longPress' ? '#0066ff' : '#e52b2b',
    } : undefined;
    return { id: `step-${event.sequence}`, path: safeImage(event.screenshot), marker, info: event.type === 'recovery' ? 'kill_apps' : 'operation', caption: `#${event.step} · ${event.title} · ${event.outcome}${event.screenshot ? '' : ' · 截图未采集'}` };
  });
  const controls = new Set(observed.filter(event => event.state && event.action).map(event => exploredControlKey(event.state!, event.action as ExploreAction)).filter(Boolean));
  const propertyStats: Record<string, any> = Object.create(null), errors: Record<string, any[]> = Object.create(null);
  for (const rule of rules) propertyStats[rule.name] = { kind: rule.kind || 'property', precond_satisfied: rule.preconditions, executed: rule.executed, pass_count: rule.passes, fail: rule.fails, error: rule.errors };
  const failures = events.filter(event => event.type === 'rule' && ['failed', 'error'].includes(event.outcome));
  for (const event of failures) {
    const name = ruleName(event), state = event.outcome === 'failed' ? 'fail' : 'error';
    const list = errors[name] ||= [];
    const existing = list.find(item => item.state === state && item.traceback === (event.detail || event.title));
    if (existing) { existing.occurrence_count++; existing.startStepsCountList.push(event.step); }
    else list.push({ state, traceback: event.detail || event.title, short_description: (event.detail || event.title).slice(0, 220), occurrence_count: 1, startStepsCountList: [event.step] });
  }
  const propertyViolations = failures.map((event, index) => ({ index: index + 1, property_name: ruleName(event), kind: propertyStats[ruleName(event)]?.kind || 'property', state: event.outcome === 'failed' ? 'fail' : 'error', interaction_pages: [`step-${event.startSequence || event.sequence}`, `step-${event.sequence}`] }));
  const exits = events.filter(event => event.type === 'app-exit' || event.type === 'recovery' && /意外退出/.test(event.title));
  const timeouts = events.filter(event => event.type === 'error' && /TimeoutError|timed out|timeout/i.test(event.detail || ''));
  const elapsed = Math.max(0, Math.floor(((summary.finishedAt ? Date.parse(summary.finishedAt) : Date.now()) - Date.parse(summary.startedAt)) / 1000));
  const duration = `${String(Math.floor(elapsed / 3600)).padStart(2, '0')}:${String(Math.floor(elapsed % 3600 / 60)).padStart(2, '0')}:${String(elapsed % 60).padStart(2, '0')}`;
  const sampled = observed.filter((_, index) => index % Math.max(1, Math.ceil(observed.length / 1000)) === 0 || index === observed.length - 1);
  const allStates = graph.states.map(state => `${state.title || 'Page State'} · ${state.id}`);
  const properties = rules.filter(rule => rule.kind !== 'invariant');
  const executedProperties = new Set<string>();
  const executionTrend = events.filter(event => event.type === 'rule' && event.title.startsWith('规则开始：') && propertyStats[ruleName(event)]?.kind !== 'invariant').map(event => {
    executedProperties.add(ruleName(event));
    return { stepsCount: event.step, executedPropertiesCount: executedProperties.size };
  });
  const issues = summary.ruleFailures + summary.ruleErrors + summary.crashCount + summary.anrCount || hasResponsivenessFindings(summary.responsiveness);
  const status = summary.status === 'completed' ? issues ? '发现异常' : '本次未发现异常' : summary.status;
  const note = `<div class="alert alert-${summary.status === 'failed' ? 'danger' : 'info'}"><strong>${escape(summary.packageName)} · ${escape(status)}</strong><br>${escape(summary.deviceLabel)} · ${escape(summary.engineVersion)}<br>iOS 页面总数未知，显示已发现状态数量而非百分比；Unexpected App Exits 是意外退出，WDA Timeouts 是通信超时，不能直接判定为崩溃或 ANR。${summary.error ? `<pre class="mt-2 mb-0">${escape(summary.error)}</pre>` : ''}</div>`;
  const extra = `<div class="container mb-5"><div class="section-block"><h2 class="section-title">运行配置与原始证据</h2><div class="table-responsive"><table class="table table-custom"><tbody>${Object.entries({ 应用: summary.packageName, 设备: `${summary.deviceLabel} · ${summary.deviceId}`, 引擎: summary.engineVersion, Figma: summary.figmaCoverage ? `已覆盖 ${summary.figmaCoverage.covered}/${summary.figmaCoverage.total} · 待确认 ${summary.figmaCoverage.review}` : "未启用", ...(summary.options.exerciseCrud ? { 业务操作验证: formatExplorationCrud(summary.crudSteps) } : {}), ...(summary.crudIssue ? { 业务验证未完成原因: summary.crudIssue } : {}), 前台恢复次数: summary.foregroundRecoveries || 0, 逐步截图: summary.options.takeScreenshots ? '开启' : '关闭', 截图失败次数: summary.screenshotErrors || 0, 随机种子: summary.options.seed ?? graph.seed, 状态转移: summary.transitionCount || 0, 自动恢复: summary.recoveryCount || 0, 规则中断: rules.reduce((sum, rule) => sum + (rule.interrupted || 0), 0), 结束原因: summary.finishReason || summary.error || summary.status }).map(([key, value]) => `<tr><th>${escape(key)}</th><td>${escape(value)}</td></tr>`).join('')}</tbody></table></div><p><a href="details.html">查看完整操作轨迹、截图与性能曲线</a>${summary.figmaCoverage ? ' · <a href="details.html#figma-coverage">Figma 覆盖清单</a>' : ''} · <a href="steps.jsonl">原始轨迹</a> · <a href="graph.json">状态图 JSON</a> · <a href="events.log">日志</a></p><p class="text-muted">未触发或中断的规则不计为通过。状态图达到数量上限时会在结束原因中注明。固定种子不能消除网络和业务数据变化。报告模板沿用 Kea2，执行引擎为 Ioser WDA Explorer。</p></div></div>`;
  const context = {
    test_time: stamp(summary.startedAt), timestamp: stamp(summary.finishedAt || new Date().toISOString()), log_stamp: summary.id,
    total_testing_time: duration, executed_events: summary.steps,
    executed_properties_count: properties.filter(rule => rule.executed > 0).length, all_properties_count: properties.length,
    page_state_count: summary.stateCount || graph.states.length, widget_coverage_count: controls.size,
    bugs_found: properties.filter(rule => rule.fails > 0 || rule.errors > 0).length,
    invariant_violations_count: rules.filter(rule => rule.kind === 'invariant' && (rule.fails > 0 || rule.errors > 0)).length,
    triggered_crash_count: summary.crashCount, triggered_anr_count: summary.anrCount,
    total_activities_count: '?', tested_activities_count: graph.states.length, total_activities: allStates, tested_activities: allStates,
    activity_count_history: Object.fromEntries(graph.states.map((state, index) => [allStates[index], state.visits])),
    take_screenshots: summary.options.takeScreenshots ?? false, screenshots, kill_apps_events: [],
    property_violations: propertyViolations, property_stats: propertyStats, property_error_details: errors,
    property_kind_summary: { all: rules.length, property: rules.filter(rule => rule.kind !== 'invariant').length, invariant: rules.filter(rule => rule.kind === 'invariant').length },
    property_stats_summary: { total_properties: rules.length, total_precond_satisfied: rules.reduce((sum, rule) => sum + rule.preconditions, 0), total_executed: summary.ruleExecutions, total_passes: rules.reduce((sum, rule) => sum + rule.passes, 0), total_fails: summary.ruleFailures, total_errors: summary.ruleErrors, properties_with_errors: rules.filter(rule => rule.fails > 0 || rule.errors > 0).length },
    coverage_data: json(sampled.map(event => ({ stepsCount: event.step, coverage: event.states || 0, testedActivitiesCount: event.transitions || 0 }))),
    widget_coverage_data: json(sampled.map(event => ({ stepsCount: event.step, coverage: event.controls || 0 }))),
    property_execution_data: json(executionTrend.filter((_, index, array) => index % Math.max(1, Math.ceil(array.length / 1000)) === 0 || index === array.length - 1)),
    crash_events: exits.map(event => ({ time: stamp(event.at), exception_type: 'Unexpected App Exit', process: summary.packageName, screenshot_id: `step-${event.sequence}`, stack_trace: event.detail || 'WDA 报告目标应用不在运行状态。未采集到可确认崩溃的系统调用栈。' })),
    anr_events: timeouts.map(event => ({ time: stamp(event.at), reason: 'WDA Timeout', process: summary.packageName, screenshot_id: `step-${event.sequence}`, trace: event.detail })),
    crash_timeline_data: '{}', ioser_status: note,
    ioser_extra: summary.purpose === 'security' ? extra : `<div class="container">${renderResponsivenessReport(summary.responsiveness, escape)}</div>${extra}`,
  };
  const html = environment.render('kea2-report.njk', context);
  fs.cpSync(path.join(resources, 'vendor'), path.join(directory, 'assets'), { recursive: true });
  fs.copyFileSync(path.join(resources, 'LICENSE.kea2'), path.join(directory, 'LICENSE.kea2'));
  fs.writeFileSync(path.join(directory, 'widget_coverage_report.txt'), [...controls].join('\n'));
  fs.writeFileSync(path.join(directory, 'index.html'), html);
  fs.writeFileSync(path.join(directory, 'bug_report.html'), html);
}
