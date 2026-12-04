export type WatchdogIncident = { at: string; pid?: number; source: '系统日志' | '系统诊断报告' };
type Unavailable = { reason: string };
export interface IosResponsiveness {
  watchdog: { count: number; incidents: WatchdogIncident[]; partial?: boolean } | Unavailable;
  hangs: { count: number; sampleSeconds: number; longestMs: number } | Unavailable;
  hitches: { count: number; sampleSeconds: number; hitchMs: number; msPerSecond: number } | Unavailable;
}

export const watchdogIncidents = (data?: IosResponsiveness) => data?.watchdog && 'count' in data.watchdog ? data.watchdog.incidents : [];

export function hasResponsivenessFindings(data?: IosResponsiveness) {
  return [data?.watchdog, data?.hangs].some(metric => metric && 'count' in metric && metric.count > 0);
}

export function responsivenessMetrics(data?: IosResponsiveness, running = false) {
  const { watchdog, hangs, hitches } = data ?? {};
  const missing = running ? '测试结束后汇总' : '未采集';
  return [
    { label: '系统 Watchdog 终止', value: watchdog && 'count' in watchdog ? `${watchdog.count} 次` : missing,
      detail: watchdog && ('reason' in watchdog ? watchdog.reason : watchdog.partial ? '仅包含已取得的系统诊断报告。' : '来自本次测试的 Simulator 系统日志和诊断报告。') },
    { label: '主线程无响应（Hang）', value: hangs && 'count' in hangs ? `${hangs.count} 次` : missing,
      detail: hangs && ('reason' in hangs ? hangs.reason : `Instruments 采样 ${hangs.sampleSeconds.toFixed(1)} 秒，统计至少 250 ms 的无响应${hangs.count ? `，最长 ${hangs.longestMs.toFixed(1)} ms` : ''}。`) },
    { label: '动画卡顿率（采样窗口）', value: hitches && 'count' in hitches ? `${hitches.msPerSecond.toFixed(2)} ms/s` : missing,
      detail: hitches && ('reason' in hitches ? hitches.reason : `Instruments 采样 ${hitches.sampleSeconds.toFixed(1)} 秒，记录 ${hitches.count} 次卡顿，累计 ${hitches.hitchMs.toFixed(1)} ms。指标按录制时长归一化。`) }
  ];
}
