import { figmaCoverageReport } from './figma-coverage';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { renderKeaReport } from './kea-report';
import { exploredControlKey, type ExploreAction } from './exploration';
import { formatExplorationCrud } from '../shared/exploration';
import { hasResponsivenessFindings } from '../shared/responsiveness';
import { renderResponsivenessReport } from './responsiveness-report';
import type { PerformanceSession, StabilitySummary } from '../shared/types';

export interface RuleStatistics { name: string; kind?: 'property' | 'invariant'; preconditions: number; executed: number; passes: number; fails: number; errors: number; skipped: number; interrupted?: number }
export interface TraceEvent {
  sequence: number; at: string; step: number; type: 'explore' | 'rule' | 'recovery' | 'guard' | 'error' | 'observe' | 'app-exit';
  crudStep?: import('../shared/exploration').ExplorationCrudStep;
  title: string; outcome: 'observed' | 'sent' | 'passed' | 'failed' | 'error' | 'recovered' | 'interrupted';
  detail?: string; state?: string; nextState?: string; screenshot?: string; action?: unknown;
  states?: number; transitions?: number; controls?: number; executedRules?: number;
  ruleName?: string; executionId?: string; startSequence?: number;
  phase?: 'before';
  screenshotSize?: { width: number; height: number };
}
export interface GraphData { seed: number; states: { id: string; title?: string; visits: number; actions: { action: { id: string; type: string }; attempts: number }[] }[]; transitions: unknown[] }
export const htmlEscape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
const e = htmlEscape;
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const imagePath = (value?: string) => value && /^screenshots\/[\w-]+\.png$/.test(value) ? value : undefined;

export function* traceRecords(directory: string): Generator<TraceEvent> {
  const file = path.join(directory, 'steps.jsonl');
  if (!fs.existsSync(file)) return;
  const descriptor = fs.openSync(file, 'r'), buffer = Buffer.alloc(65536), decoder = new StringDecoder('utf8');
  let pending = '';
  function parse(line: string): TraceEvent | undefined {
    try { const value = JSON.parse(line); return value && Number.isSafeInteger(value.step) && value.step >= 0 && Number.isSafeInteger(value.sequence) ? value : undefined; } catch { return; }
  }
  try {
    let length: number;
    while ((length = fs.readSync(descriptor, buffer)) > 0) {
      const lines = (pending + decoder.write(buffer.subarray(0, length))).split('\n'); pending = lines.pop()!;
      for (const line of lines) { const value = parse(line); if (value) yield value; }
    }
    const value = parse(pending + decoder.end()); if (value) yield value;
  } finally { fs.closeSync(descriptor); }
}
export const readTrace = (directory: string) => [...traceRecords(directory)];
export function logTail(file: string, maxBytes = 256 * 1024) {
  if (!fs.existsSync(file)) return '';
  const size = fs.statSync(file).size, count = Math.min(size, maxBytes), buffer = Buffer.alloc(count), descriptor = fs.openSync(file, 'r');
  try { fs.readSync(descriptor, buffer, 0, count, size - count); } finally { fs.closeSync(descriptor); }
  const text = buffer.toString('utf8');
  return count < size ? text.slice(text.indexOf('\n') + 1) : text;
}
function chart(points: { x: number; y: number }[], title: string, color: string) {
  if (!points.length) return `<section class="panel"><h2>${e(title)}</h2><p class="muted">暂无采样数据</p></section>`;
  const maxX = points.reduce((max, point) => Math.max(max, point.x), 1), maxY = points.reduce((max, point) => Math.max(max, point.y), 1);
  // Keep the actual first/last observations while bounding the rendered SVG size.
  const selected = points.filter((_, i) => i % Math.max(1, Math.ceil(points.length / 1000)) === 0 || i === points.length - 1);
  const polyline = selected.map(p => `${50 + p.x / maxX * 900},${220 - p.y / maxY * 180}`).join(' ');
  return `<section class="panel"><h2>${e(title)}</h2><svg viewBox="0 0 1000 270" role="img" aria-label="${e(title)}"><path d="M50 30V220H970" fill="none" stroke="#d9e2ec"/><text x="4" y="40">${maxY.toFixed(1)}</text><text x="25" y="224">0</text><text x="50" y="250">0</text><text x="850" y="250">${maxX.toFixed(0)} 事件 / 秒</text><polyline points="${polyline}" fill="none" stroke="${color}" stroke-width="3" stroke-linejoin="round"/></svg></section>`;
}
function table(headings: string[], rows: string[][], empty: string) {
  return `<div class="table-wrap"><table><thead><tr>${headings.map(h => `<th>${e(h)}</th>`).join('')}</tr></thead><tbody>${rows.length ? rows.map(row => `<tr data-search="${e(row.join(' ').replace(/<[^>]*>/g, ''))}">${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${headings.length}" class="muted">${e(empty)}</td></tr>`}</tbody></table></div>`;
}
const script = `document.querySelectorAll('[data-filter]').forEach(input=>input.addEventListener('input',()=>{const value=input.value.toLocaleLowerCase();document.querySelectorAll('#'+input.dataset.filter+' [data-search]').forEach(row=>{row.hidden=!row.dataset.search.toLocaleLowerCase().includes(value);});}));document.querySelectorAll('[data-sort]').forEach(button=>button.addEventListener('click',()=>{const body=document.querySelector('#'+button.dataset.sort+' tbody');const rows=[...body.querySelectorAll('tr[data-search]')];const index=Number(button.dataset.column);const direction=button.dataset.direction==='down'?1:-1;rows.sort((a,b)=>(Number(a.cells[index].textContent)-Number(b.cells[index].textContent))*direction);rows.forEach(row=>body.appendChild(row));button.dataset.direction=direction===1?'up':'down';}));`;
const scriptHash = createHash('sha256').update(script).digest('base64');

export function writeStabilityReport(directory: string, summary: StabilitySummary, graph: GraphData, rules: RuleStatistics[], performance?: PerformanceSession) {
  const events = readTrace(directory);
  const issues = events.filter(event => event.outcome === 'failed' || event.outcome === 'error' || event.type === 'app-exit' || event.type === 'recovery' && /意外退出/.test(event.title));
  const grouped = new Map<string, { event: TraceEvent; steps: number[] }>();
  for (const event of issues) {
    const key = createHash('sha256').update(event.title + '\0' + (event.detail || '')).digest('hex');
    const existing = grouped.get(key);
    if (existing) existing.steps.push(event.step); else grouped.set(key, { event, steps: [event.step] });
  }
  const stats = summary.status === 'completed' ? issues.length || hasResponsivenessFindings(summary.responsiveness) ? '发现异常' : '本次未发现异常' : ({ starting: '准备中', running: '运行中', stopping: '停止中', stopped: '已停止', failed: '执行失败', interrupted: '已中断' } as Record<string, string>)[summary.status];
  const duration = Math.max(0, Math.floor(((summary.finishedAt ? Date.parse(summary.finishedAt) : Date.now()) - Date.parse(summary.startedAt)) / 1000));
  const elapsed = `${String(Math.floor(duration / 3600)).padStart(2, '0')}:${String(Math.floor(duration % 3600 / 60)).padStart(2, '0')}:${String(duration % 60).padStart(2, '0')}`;
  const card = (value: unknown, label: string, tone = '') => `<div class="stat ${tone}"><strong>${e(value)}</strong><span>${e(label)}</span></div>`;
  const controls = new Set(events.filter(event => event.type === 'explore' && event.outcome === 'observed' && event.state && event.action).map(event => exploredControlKey(event.state!, event.action as ExploreAction)).filter(Boolean));
  const triggered = rules.filter(rule => rule.executed > 0).length;
  const summaryHtml = `<section class="panel"><h2>测试概览 <small>Test Summary</small></h2><h3>基础数据</h3><div class="stats">${card(elapsed, '测试时长')}${card(summary.steps, '已发送探索事件', 'green')}${card(`${triggered}/${rules.length}`, '已执行规则')}${card(summary.stateCount || graph.states.length, '已发现页面状态')}${card(controls.size, '去重已触发控件')}</div><h3>异常数据</h3><div class="stats four">${card(rules.filter(rule => rule.kind !== 'invariant').reduce((sum, rule) => sum + rule.fails, 0), '业务规则违规', 'red')}${card(rules.filter(rule => rule.kind === 'invariant').reduce((sum, rule) => sum + rule.fails, 0), '不变量违规', 'amber')}${card(summary.ruleErrors, '规则执行错误', 'amber')}${card(summary.crashCount, '应用意外退出', 'red')}${card(summary.anrCount, 'WDA 超时', 'amber')}</div><p class="notice">${e(stats)}。iOS 无 Android Activity 总数，页面总数未知，因此不显示页面覆盖百分比。控件计数来自已观察到结果的操作；未触发的规则不计为通过。应用意外退出需结合系统诊断确认，WDA 超时不等同于 ANR。</p></section>`;
  const trend = events.filter(event => event.type === 'explore' && event.outcome === 'observed');
  const charts = chart(trend.map(event => ({ x: event.step, y: event.states || 0 })), '页面状态发现趋势 · Page State Discovery', '#3498db') + chart(trend.map(event => ({ x: event.step, y: event.controls || 0 })), '控件触发趋势 · Widget Coverage', '#2ecc71') + chart(events.filter(event => event.executedRules !== undefined).map(event => ({ x: event.step, y: event.executedRules || 0 })), '规则执行趋势 · Property Execution', '#9b59b6');
  const stateRows = graph.states.map(state => [e(state.id), String(state.visits), String(state.actions.filter(action => action.attempts > 0).length), String(state.actions.length)]);
  const statesHtml = `<section class="panel" id="states"><h2>页面状态遍历 <small>Page State Exploration</small></h2><input data-filter="states" placeholder="搜索页面状态…" aria-label="搜索页面状态"><button data-sort="states" data-column="1">按访问次数排序</button>${table(['页面状态', '观察次数', '已尝试动作', '已发现动作'], stateRows, '未获取到页面状态。')}<p class="muted">这是可访问性控件树的抽象状态；不同状态不等同于不同业务页面，也不是源码覆盖率。${summary.graphLimited ? '状态图达到本次数量上限，已结束探索并保存已有数据。' : ''}</p></section>`;
  const problemRows = [...grouped.values()].map(({ event, steps }) => [e(event.title), String(steps.length), e(steps.join(', ')), `<details><summary>查看错误与上下文</summary><pre>${e(event.detail || '无附加错误信息')}</pre>${imagePath(event.screenshot) ? `<a href="${imagePath(event.screenshot)}"><img class="evidence" loading="lazy" src="${imagePath(event.screenshot)}" alt="异常截图"></a>` : ''}</details>`]);
  const problemHtml = `<section class="panel" id="problems"><h2>退出、通信异常与规则违规 <small>Failures &amp; Violations</small></h2>${table(['问题', '出现次数', '事件步骤', '详情'], problemRows, '本次未记录上述异常；这不代表未探索页面不存在问题。')}${summary.error ? `<pre class="error">${e(summary.error)}</pre>` : ''}<p class="muted">未接入 Android ANR 指标。完整错误链及操作轨迹保存在原始日志中。</p></section>`;
  const ruleHtml = `<section class="panel" id="rules"><h2>规则检查统计 <small>Property Checking Statistics</small></h2><input data-filter="rules" placeholder="搜索规则名称…" aria-label="搜索规则名称"><button data-sort="rules" data-column="6">按失败次数排序</button>${table(['规则名称', '类型', '前置满足', '执行', '通过', '未触发', '失败', '错误', '中断'], rules.map(rule => [e(rule.name), e(rule.kind || 'property'), String(rule.preconditions), String(rule.executed), String(rule.passes), String(rule.skipped), String(rule.fails), String(rule.errors), String(rule.interrupted || 0)]), '本次没有配置业务规则。')}</section>`;
  const screenshots = events.filter(event => imagePath(event.screenshot));
  const screenshotHtml = `<section class="panel"><h2>测试截图 <small>Test Screenshots</small></h2><div class="screenshots">${screenshots.length ? screenshots.map(event => `<figure><a href="${imagePath(event.screenshot)}"><img loading="lazy" src="${imagePath(event.screenshot)}" alt="事件 ${event.step} 的截图"></a><figcaption>#${event.step} · ${e(event.title)}<small>${e(time(event.at))}</small></figcaption></figure>`).join('') : !summary.options.takeScreenshots ? '<p class="muted">本次未开启逐步截图。</p>' : '<p class="muted">已开启每步截图，但本次未能采集到有效截图。请查看执行日志。</p>'}</div></section>`;
  const timeline = `<section class="panel" id="timeline"><h2>操作轨迹 <small>Event Timeline</small></h2><input data-filter="timeline" placeholder="搜索操作、状态或错误…" aria-label="搜索操作轨迹">${events.length > 5000 ? '<p class="notice">页面展示最近 5000 条，完整数据请下载 steps.jsonl。</p>' : ''}${table(['序号 / 事件', '时间', '类型', '动作与结果', '状态转移', '截图'], events.slice(-5000).map(event => [e(`${event.sequence} / #${event.step}`), e(time(event.at)), e(event.type), `<details><summary>${e(event.title)} · ${e(event.outcome)}</summary><pre>${e(event.detail || '')}${event.action ? '\n' + e(JSON.stringify(event.action, null, 2)) : ''}</pre></details>`, e(`${event.state?.slice(0, 10) || '—'} → ${event.nextState?.slice(0, 10) || '—'}`), imagePath(event.screenshot) ? `<a href="${imagePath(event.screenshot)}"><img class="step-image" loading="lazy" src="${imagePath(event.screenshot)}" alt="步骤 ${event.step} 的截图"></a>` : '—']), '暂无操作记录。')}</section>`;
  const responsiveness = summary.purpose === 'security' ? '' : renderResponsivenessReport(summary.responsiveness, e);
  const performanceHtml = responsiveness + (performance ? `<h2 class="outside-title">性能监控 · Simulator 进程</h2><p class="muted">CPU 和 RSS 来自 Mac 上的模拟器进程，不能代表真实 iPhone。${e(performance.error || '')}</p><div class="charts">${chart(performance.samples.filter(sample => sample.cpuPercent !== null).map(sample => ({ x: sample.elapsedMs / 1000, y: sample.cpuPercent! })), 'CPU 占 Mac 全部核心比例（%）', '#7957d7')}${chart(performance.samples.map(sample => ({ x: sample.elapsedMs / 1000, y: sample.memoryPssMb })), 'RSS 内存（MB）', '#398b9b')}</div>` : '');
  const metadata = `<section class="panel"><h2>运行配置与原始证据</h2><dl>${Object.entries({ 应用: summary.packageName, 模拟器: `${summary.deviceLabel} · ${summary.deviceId}`, 引擎: summary.engineVersion, 策略: '状态图 + 未探索路径优先 + 五步 Double SARSA', ...(summary.options.exerciseCrud ? { 业务操作验证: formatExplorationCrud(summary.crudSteps) } : {}), ...(summary.crudIssue ? { 业务验证未完成原因: summary.crudIssue } : {}), 前台恢复次数: summary.foregroundRecoveries || 0, 随机种子: summary.options.seed ?? graph.seed, 截图失败次数: summary.screenshotErrors || 0, 逐步截图: !summary.options.takeScreenshots ? '关闭' : '开启', 开始: time(summary.startedAt), 结束: summary.finishedAt ? time(summary.finishedAt) : '—', 结束原因: summary.finishReason || summary.error || summary.status, 状态转移: summary.transitionCount || 0, 恢复次数: summary.recoveryCount || 0 }).map(([key, value]) => `<dt>${e(key)}</dt><dd>${e(value)}</dd>`).join('')}</dl><p><a href="steps.jsonl">原始事件轨迹</a> · <a href="graph.json">状态转移图 JSON</a> · <a href="events.log">执行日志</a>${performance ? ' · <a href="performance.json">性能采样</a>' : ''}</p><p class="muted">固定种子能重现策略的选择顺序，但网络响应、数据和页面变化可能导致实际路径不同。报告结构参考 Kea2，执行引擎为 Ioser WDA Explorer。截图失败会单独计数，无法采集的图片不会用其他步骤的图片代替。</p></section>`;
  const css = `*{box-sizing:border-box}body{margin:0;background:#f6f8fa;color:#2c3e50;font:15px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}header{background:linear-gradient(120deg,#3498db,#2ecc71);color:white;text-align:center;padding:34px 20px;border-radius:0 0 20px 20px}header h1{margin:0 0 8px;font-size:32px}header p{margin:4px}main{max-width:1500px;margin:34px auto;padding:0 24px}.panel{background:white;padding:24px;border-radius:12px;box-shadow:0 2px 6px #2333440c;margin-bottom:24px;min-width:0}h2{font-size:23px;margin:0 0 22px}h2:after{content:"";display:block;margin-top:8px;width:50px;height:3px;background:linear-gradient(90deg,#3498db,#2ecc71)}h2 small{font-size:13px;color:#8493a4;font-weight:400;margin-left:8px}h3{text-transform:uppercase;font-size:13px;letter-spacing:1px;margin:22px 0 12px}.stats{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px}.stats.four{grid-template-columns:repeat(4,minmax(0,1fr))}.stat{background:#f7f9fb;text-align:center;padding:22px 10px;border-radius:9px;display:flex;flex-direction:column;gap:5px}.stat strong{font-size:29px;color:#3498db}.stat span{font-size:12px;color:#73808d}.stat.green strong{color:#27ae60}.stat.red strong,.error{color:#e74c3c}.stat.amber strong{color:#ef9b00}.notice{background:#f1f7fc;border-left:3px solid #3498db;padding:13px 16px;font-size:13px}.muted{color:#8493a4;font-size:13px}.charts{display:grid;grid-template-columns:1fr 1fr;gap:20px}.charts>.panel{margin-bottom:4px}svg{width:100%;height:auto;max-height:270px}svg text{font-size:12px;fill:#8493a4}table{width:100%;border-collapse:collapse;font-size:13px}th,td{padding:12px;text-align:left;border-bottom:1px solid #e9edf2;vertical-align:top}th{background:#f4f7fb;white-space:nowrap}.table-wrap{overflow:auto}tr[hidden]{display:none}input,button{font:inherit;padding:8px 12px;border:1px solid #dbe2ea;border-radius:6px;background:#fff;margin:0 8px 16px 0}input{min-width:250px}button{cursor:pointer;color:#3486c0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:12px/1.7 ui-monospace,monospace;background:#f6f8fa;padding:14px;max-height:400px;overflow:auto}details summary{cursor:pointer;color:#3486c0}.screenshots{display:flex;gap:18px;overflow:auto}.screenshots figure{margin:0;flex:0 0 190px}.screenshots img{width:190px;height:330px;object-fit:contain;background:#f4f6fa;border:1px solid #e5eaf0;border-radius:8px}.screenshots figcaption{font-size:12px}.screenshots small{display:block;color:#8493a4}.step-image{width:64px;max-height:110px;object-fit:contain}.evidence{max-width:260px;max-height:400px}a{color:#2980b9}dl{display:grid;grid-template-columns:140px 1fr;gap:7px}dt{color:#8493a4}dd{margin:0;overflow-wrap:anywhere}footer{text-align:center;color:#8493a4;padding:25px;font-size:12px}@media(max-width:850px){.stats,.stats.four{grid-template-columns:repeat(2,minmax(0,1fr))}.charts{grid-template-columns:1fr}main{padding:0 12px}.panel{padding:16px}}`;
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; script-src 'sha256-${scriptHash}'; base-uri 'none'"><title>Ioser · iOS 稳定性报告</title><style>${css}</style></head><body><header><h1>Ioser iOS Test Report</h1><p>${e(summary.packageName)} · ${e(stats)}</p><p>Test Time: ${e(time(summary.startedAt))} · Log Stamp: ${e(summary.id)}</p></header><main>${summaryHtml}${summary.figmaCoverage ? `<section class="panel" id="figma-coverage">${figmaCoverageReport(directory, e)}</section>` : ''}<div class="charts">${charts}</div>${statesHtml}${screenshotHtml}${problemHtml}${ruleHtml}${performanceHtml}${timeline}${metadata}</main><footer>Ioser WDA Explorer · Generated at ${e(time(new Date().toISOString()))}</footer><script>${script}</script></body></html>`;
  fs.writeFileSync(path.join(directory, 'details.html'), html);
  fs.writeFileSync(path.join(directory, 'events.html'), html);
  fs.writeFileSync(path.join(directory, 'graph.json'), JSON.stringify(graph, null, 2));
  fs.writeFileSync(path.join(directory, 'rules-statistics.json'), JSON.stringify(rules, null, 2));
  if (performance) fs.writeFileSync(path.join(directory, 'performance.json'), JSON.stringify(performance));
  renderKeaReport(directory, summary, graph, rules, events);
}
