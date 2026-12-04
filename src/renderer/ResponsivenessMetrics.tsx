import React from 'react';
import { responsivenessMetrics, watchdogIncidents, type IosResponsiveness } from '../shared/responsiveness';

export function ResponsivenessMetrics({ data, running }: { data?: IosResponsiveness; running: boolean }) {
  const incidents = watchdogIncidents(data);
  return <section className="stability-log-card">
    <header><h2>iOS 响应性</h2></header>
    {responsivenessMetrics(data, running).map(metric => <p key={metric.label}>
      <strong>{metric.label} · {metric.value}</strong>{metric.detail && <><br/>{metric.detail}</>}
    </p>)}
    {!!incidents.length && <details><summary>Watchdog 终止证据</summary><ul>{incidents.map(item => <li key={`${item.at}:${item.pid ?? ''}`}>
      {new Date(item.at).toLocaleString('zh-CN')} · {item.source}{item.pid && ` · PID ${item.pid}`} · 0x8badf00d
    </li>)}</ul></details>}
  </section>;
}
