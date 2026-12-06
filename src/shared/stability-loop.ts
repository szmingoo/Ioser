import type { FigmaCoverageProgress, PerformancePoint, StabilityOptions } from './types';
import type { IosResponsiveness } from './responsiveness';

type LoopTarget = { deviceId: string; packageName: string };

export type StabilityLoopInput = LoopTarget & (
  | { mode: 'script'; scriptId: string; rounds: number; settleSeconds: number; successText?: string; timing?: { from: number; to: number } }
  | { mode: 'exploration'; options: Pick<StabilityOptions, 'minutes' | 'throttleMs' | 'maxEvents' | 'figmaLink' | 'login'> }
);

export interface StabilityLoopRound {
  index: number;
  status: 'passed' | 'failed' | 'cancelled';
  elapsedMs: number;
  message: string;
  timingMs?: number;
  rssMb?: number;
  processes?: string[];
  sampleError?: string;
  evidence?: { screenshot?: boolean; log?: boolean };
}

export interface StabilityLoopRecord extends LoopTarget {
  id: string;
  mode: StabilityLoopInput['mode'];
  name: string;
  deviceLabel: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted';
  message: string;
  targetRounds?: number;
  currentRound?: number;
  minutes?: number;
  revision?: string;
  performanceId?: string;
  performanceError?: string;
  responsiveness?: IosResponsiveness;
  results: StabilityLoopRound[];
  exploration?: { id: string; events: number; appExits: number; timeouts: number; ruleFailures: number; loginStatus?: string; figmaCoverage?: FigmaCoverageProgress };
}

export type StabilityLoopEvidence = { screenshot?: string; log?: string };
export const loopStatus = { running: '测试中', completed: '已完成', failed: '失败', stopped: '已停止', interrupted: '已中断' } as const;

// iOSer 的录制脚本回放直接走 WDA，不生成 Midscene 报告；只有 WDA 探索有独立的 Kea2 风格报告。
export function loopNativeReportReady(record: Pick<StabilityLoopRecord, 'mode' | 'exploration'>) {
  return record.mode === 'exploration' && Boolean(record.exploration?.id);
}
export function loopNativeReportLabel(record: Pick<StabilityLoopRecord, 'mode'>) {
  return record.mode === 'exploration' ? '探索报告' : 'Midscene 报告';
}

export function loopTiming(rounds: StabilityLoopRound[]) {
  const times = rounds.flatMap(round => round.status === 'passed' && round.timingMs !== undefined ? [round.timingMs] : []).sort((a, b) => a - b);
  return { count: times.length, p95: times[Math.ceil(times.length * 0.95) - 1] };
}

export function memoryTrend(samples: { index: number; rssMb?: number; processes?: string[] }[]) {
  const baseline: number[] = [];
  let previous = '', index = -1;
  for (const sample of samples) {
    const identity = sample.processes?.join(',') || '';
    if (sample.index !== index + 1 || identity !== previous || sample.rssMb === undefined) baseline.length = 0;
    if (identity && sample.rssMb !== undefined) baseline.push(sample.rssMb);
    index = sample.index;
    previous = identity;
  }
  const recent = baseline.slice(-4);
  if (recent.length < 4) return '样本不足';
  const growing = recent.every((rss, i) => i === 0 || rss > recent[i - 1]) && recent[3] - recent[0] >= Math.max(8, recent[0] * 0.05);
  return growing ? 'RSS 持续增长，建议复测' : '未发现持续增长';
}

export function explorationMemory(samples: PerformancePoint[]) {
  const windows = new Map<number, { values: PerformancePoint[]; identities: Set<string> }>();
  const completeMinutes = Math.floor((samples.at(-1)?.elapsedMs ?? 0) / 60_000);
  for (const point of samples) {
    const minute = Math.floor(point.elapsedMs / 60_000);
    if (minute >= completeMinutes) continue;
    const window = windows.get(minute) ?? { values: [], identities: new Set<string>() };
    window.identities.add(point.processIdentities?.join(',') || '');
    if (point.processIdentities?.length) window.values.push(point);
    windows.set(minute, window);
  }
  return memoryTrend([...windows].flatMap(([minute, window]) => window.values.length >= 3 && window.identities.size === 1 ? [{
    index: minute, processes: window.values[0].processIdentities, rssMb: Math.min(...window.values.map(point => point.memoryPssMb))
  }] : []));
}
