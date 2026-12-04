import os from 'node:os';
import { command, xcrun } from './native';
import { validateSimulatorId } from './ios';
import { listInstalledApplications, validateBundleId } from './apps';
import type { InstalledApplication, PerformancePoint } from '../shared/types';

export const validatePackageName = validateBundleId;
export interface ProcessCpu { pid: number; startedAt: string; cpuMs: number; rssKb: number }
export interface PerformanceReading { at: number; processes: ProcessCpu[]; rssKb: number; totalMemoryKb: number; processCount: number; cpuCount: number; incomplete?: boolean }
export async function installedApplications(_dataPath: string, deviceId: string): Promise<InstalledApplication[]> {
  return listInstalledApplications(deviceId);
}
export function parseLaunchctlPids(output: string, bundleId: string): number[] {
  validateBundleId(bundleId);
  return output.split(/\r?\n/).flatMap(line => {
    const match = line.trim().match(/^(\d+)\s+\S+\s+(.+)$/);
    if (!match) return [];
    const label = match[2];
    return label.startsWith(`UIKitApplication:${bundleId}[`) || label.startsWith(`application.${bundleId}.`) ? [Number(match[1])] : [];
  });
}
export function parseProcessMetrics(output: string) {
  const lines = output.trim().split(/\r?\n/).filter(Boolean);
  const processes = lines.map(line => {
    // Darwin ps: pid, accumulated user+system CPU time (minutes:ss.cs),
    // RSS KiB, then lstart in the C locale. Do not sample ps's %cpu estimate.
    const match = line.trim().match(/^(\d+)\s+(\d+):([0-5]\d)\.(\d{2})\s+(\d+)\s+([A-Za-z]{3}\s+[A-Za-z]{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})$/);
    if (!match) throw new Error('无法解析 Simulator 进程 CPU/RSS。');
    return { pid: Number(match[1]), cpuMs: (Number(match[2]) * 60 + Number(match[3])) * 1000 + Number(match[4]) * 10, rssKb: Number(match[5]), startedAt: match[6].replace(/\s+/g, ' ') };
  });
  return { processes, rssKb: processes.reduce((sum, item) => sum + item.rssKb, 0) };
}
export async function readPerformance(_dataPath: string, deviceId: string, bundleId: string, signal?: AbortSignal): Promise<PerformanceReading> {
  validateSimulatorId(deviceId); validateBundleId(bundleId);
  const pids = parseLaunchctlPids(await xcrun(['simctl', 'spawn', deviceId, 'launchctl', 'list'], 10000, signal), bundleId);
  let metrics: { processes: ProcessCpu[]; rssKb: number } = { processes: [], rssKb: 0 };
  if (pids.length) {
    try { metrics = parseProcessMetrics(await command('/bin/ps', ['-p', pids.join(','), '-o', 'pid=,time=,rss=,lstart='], 10000, signal)); }
    catch (error: any) {
      // An app may exit between launchctl and ps. Resume waiting at the next sample.
      if (error.cause?.code !== 1 || error.stdout?.trim()) throw error;
    }
  }
  return { at: Date.now(), ...metrics, totalMemoryKb: os.totalmem() / 1024, processCount: metrics.processes.length, cpuCount: Math.max(1, os.cpus().length), incomplete: metrics.processes.length > 0 && metrics.processes.length !== pids.length };
}
export const processIdentities = (reading: PerformanceReading) => reading.processes.map(item => `${item.pid}:${item.startedAt}`).sort();

export function performancePoint(current: PerformanceReading, previous: PerformanceReading | undefined, startedAt: number): PerformancePoint {
  let cpuPercent: number | null = current.processes.length || current.incomplete ? null : 0;
  if (previous && !current.incomplete && !previous.incomplete && current.at > previous.at && current.cpuCount === previous.cpuCount && current.processes.length && current.processes.length === previous.processes.length) {
    const before = new Map(previous.processes.map(item => [item.pid, item]));
    if (current.processes.every(item => before.get(item.pid)?.startedAt === item.startedAt && item.cpuMs >= before.get(item.pid)!.cpuMs)) {
      const delta = current.processes.reduce((sum, item) => sum + item.cpuMs - before.get(item.pid)!.cpuMs, 0);
      cpuPercent = Math.max(0, Math.min(100, delta / (current.at - previous.at) / current.cpuCount * 100));
    }
  }
  // memoryPssMb is retained in the storage schema; on Simulator its value is RSS, never Android PSS.
  return { at: current.at, elapsedMs: Math.max(0, current.at - startedAt), cpuPercent, memoryPssMb: current.rssKb / 1024,
    memoryPercent: current.rssKb / current.totalMemoryKb * 100, processCount: current.processCount,
    ...(!current.incomplete && current.processCount > 0 ? { processIdentities: processIdentities(current) } : {}) };
}
