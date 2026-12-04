import { explorationMemory, loopStatus, loopTiming, memoryTrend, type StabilityLoopEvidence, type StabilityLoopRecord } from '../shared/stability-loop';
import type { PerformancePoint, PerformanceSession } from '../shared/types';
import { renderResponsivenessReport } from './responsiveness-report';

const escape = (value: unknown) => String(value ?? '—').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]!));

function chart(samples: PerformancePoint[], name: string, metric: 'cpuPercent' | 'memoryPssMb', unit: string) {
  const peak = Math.max(5, ...samples.map(item => item[metric] ?? 0));
  const duration = Math.max(1, samples.at(-1)?.elapsedMs ?? 0);
  const points = samples.map((point, index) => point[metric] === null ? '' :
    `${index && samples[index - 1][metric] !== null ? 'L' : 'M'}${(50 + point.elapsedMs / duration * 610).toFixed(1)} ${(175 - point[metric]! / peak * 140).toFixed(1)}`).join(' ');
  if (!points.trim()) return `<h2>${name}</h2><p>暂无采样数据。</p>`;
  return `<h2>${name}</h2><svg viewBox="0 0 700 215" role="img" aria-label="${name}"><path d="M50 28V175H660" fill="none" stroke="#a9a2b5"/><path d="${points}" fill="none" stroke="#7354d8" stroke-width="2"/><text x="4" y="32">${peak.toFixed(1)}${unit}</text><text x="47" y="200">0 s</text><text x="615" y="200">${(duration / 1000).toFixed(1)} s</text></svg>`;
}

export function renderStabilityLoopReport(record: StabilityLoopRecord, performance: PerformanceSession | undefined, evidence: (index: number) => StabilityLoopEvidence) {
  const samples = performance?.samples || [];
  const timing = loopTiming(record.results);
  const memory = record.mode === 'script' ? memoryTrend(record.results) : explorationMemory(samples);
  const rounds = record.results.map(round => `<tr><td>${round.index}</td><td>${{ passed: '通过', failed: '失败', cancelled: '已取消' }[round.status]}</td><td>${(round.elapsedMs / 1000).toFixed(1)} s</td><td>${escape(round.rssMb?.toFixed(2))}</td><td>${escape(round.timingMs)}</td><td>${escape(round.message)}${round.sampleError ? `<br>${escape(round.sampleError)}` : ''}</td></tr>`).join('');
  const attachments = record.results.filter(round => round.evidence?.screenshot || round.evidence?.log).map(round => {
    const item = evidence(round.index);
    return `<section><h3>第 ${round.index} 轮</h3>${item.screenshot ? `<img alt="故障截图" src="${escape(item.screenshot)}">` : ''}${item.log ? `<pre>${escape(item.log)}</pre>` : ''}</section>`;
  }).join('');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>Ioser 稳定性测试报告</title><style>body{max-width:960px;margin:36px auto;padding:0 20px;font:15px/1.65 system-ui,sans-serif;color:#282338}h1,h2{line-height:1.3}table{border-collapse:collapse;width:100%}td,th{border:1px solid #e1dbe8;padding:7px;text-align:left}img{max-width:min(100%,360px)}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#f4f0fb;padding:12px}svg{width:100%;height:auto;max-height:230px}</style></head><body>
<h1>${escape(record.name)} · 稳定性测试</h1><p>${escape(record.deviceLabel)} · ${escape(record.packageName)}</p><p>${escape(record.startedAt)} 至 ${escape(record.finishedAt)} · ${loopStatus[record.status]}</p><p>${escape(record.message)}</p>
${record.revision ? `<p>脚本版本 ${escape(record.revision)}</p>` : ''}
${record.exploration ? `<p>探索事件 ${record.exploration.events} · 应用意外退出 ${record.exploration.appExits} · WDA 超时 ${record.exploration.timeouts} · 规则异常 ${record.exploration.ruleFailures}</p>` : ''}
<p>内存趋势 ${memory}。以同一组进程的 RSS 为基线。</p>${timing.count ? `<p>成功计时样本 ${timing.count} · P95 ${timing.p95} ms</p>` : ''}
${record.performanceError ? `<p>采样错误 ${escape(record.performanceError)}</p>` : ''}
${renderResponsivenessReport(record.responsiveness, escape)}
${chart(samples, '应用 CPU 占用', 'cpuPercent', '%')}${chart(samples, '应用内存 RSS', 'memoryPssMb', ' MB')}
<h2>执行结果</h2><table><thead><tr><th>轮次</th><th>结果</th><th>耗时</th><th>RSS（MB）</th><th>步骤区间（ms）</th><th>详情</th></tr></thead><tbody>${rounds}</tbody></table>
${attachments ? `<h2>故障证据</h2>${attachments}` : ''}</body></html>`;
}
