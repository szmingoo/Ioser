import { responsivenessMetrics, watchdogIncidents, type IosResponsiveness } from '../shared/responsiveness';

export function renderResponsivenessReport(data: IosResponsiveness | undefined, escape: (value: unknown) => string) {
  const rows = responsivenessMetrics(data).map(({ label, value, detail }) =>
    `<dt>${escape(label)}</dt><dd><strong>${escape(value)}</strong>${detail ? `<br>${escape(detail)}` : ''}</dd>`).join('');
  const incidents = watchdogIncidents(data).map(item => `<li>${escape(new Date(item.at).toLocaleString('zh-CN'))} · ${escape(item.source)}${item.pid ? ` · PID ${escape(item.pid)}` : ''} · 0x8badf00d</li>`).join('');
  return `<section class="panel section-block" id="ios-responsiveness"><h2>iOS 响应性</h2><dl>${rows}</dl>${incidents ? `<h3>Watchdog 终止证据</h3><ul>${incidents}</ul>` : ''}</section>`;
}
