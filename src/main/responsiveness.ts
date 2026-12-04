import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateBundleId } from './apps';
import { validateSimulatorId } from './ios';
import { xcrun } from './native';
import type { IosResponsiveness, WatchdogIncident } from '../shared/responsiveness';

const watchdogCode = /\b(?:0x)?8badf00d\b|\b2343432205\b/i;
const watchdogSystem = /^(?:springboard|frontboard|runningboardd?|launchd_sim)$/i;
const logTimestamp = (value: string) => Date.parse(value.replace(' ', 'T').replace(/\s+(?=[+-]\d{4}$)/, ''));

export function parseWatchdogLog(output: string, bundleId: string, from: number, until: number): WatchdogIncident[] {
  const bundlePattern = validateBundleId(bundleId).replaceAll('.', '\\.');
  const bundle = new RegExp(`(?<![\\w.-])${bundlePattern}(?![\\w.-])`, 'i');
  const pidAfterBundle = new RegExp(`${bundle.source}(?:\\([^>]*?\\))?>?\\s*:\\s*(\\d+)`, 'i');
  return output.split(/\r?\n/).flatMap(line => {
    if (!line.trim()) return [];
    const entry = JSON.parse(line);
    const message: unknown = entry.eventMessage;
    if (typeof message !== 'string' || !watchdogSystem.test(String(entry.processImagePath || entry.process || '').split('/').at(-1) ?? '') ||
        !bundle.test(message) || !watchdogCode.test(message) || !/terminat|exited|killed|killing|watchdog transgression/i.test(message)) return [];
    const at = logTimestamp(String(entry.timestamp));
    if (!Number.isFinite(at) || at < from || at > until) return [];
    const pid = pidAfterBundle.exec(message)?.[1];
    return [{ at: new Date(at).toISOString(), ...(pid ? { pid: Number(pid) } : {}), source: '系统日志' as const }];
  });
}

export function parseWatchdogReport(contents: string, deviceId: string, bundleId: string, from: number, until: number): WatchdogIncident | undefined {
  const line = contents.indexOf('\n');
  if (line < 0) return;
  const metadata = JSON.parse(contents.slice(0, line));
  if (String(metadata.bug_type) !== '309' || metadata.bundleID && metadata.bundleID !== bundleId) return;
  const report = JSON.parse(contents.slice(line + 1));
  const at = logTimestamp(String(report.captureTime));
  if (!Number.isFinite(at) || at < from || at > until || (report.bundleInfo?.CFBundleIdentifier || metadata.bundleID) !== bundleId) return;
  if (!String(report.procPath).toLowerCase().includes(`/coresimulator/devices/${deviceId.toLowerCase()}/`)) return;
  const termination = report.termination;
  if (!watchdogSystem.test(String(termination?.namespace)) || !watchdogCode.test(String(termination?.code))) return;
  return { at: new Date(at).toISOString(), ...(Number.isSafeInteger(report.pid) ? { pid: report.pid } : {}), source: '系统诊断报告' };
}

export function mergeWatchdogIncidents(incidents: WatchdogIncident[]) {
  const confirmed: WatchdogIncident[] = [];
  for (const incident of [...incidents].sort((a, b) => a.at.localeCompare(b.at))) {
    // The same termination can be logged by several services and also have an .ips report.
    const duplicate = confirmed.findIndex(other => Math.abs(Date.parse(other.at) - Date.parse(incident.at)) <= (other.pid && incident.pid ? 10_000 : 2_000) &&
      (!other.pid || !incident.pid || other.pid === incident.pid));
    if (duplicate < 0) confirmed.push(incident);
    else if (incident.source === '系统诊断报告' || !confirmed[duplicate].pid && incident.pid) confirmed[duplicate] = incident;
  }
  return confirmed;
}

async function readReports(deviceId: string, bundleId: string, from: number, until: number) {
  const folder = path.join(os.homedir(), 'Library', 'Logs', 'DiagnosticReports');
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => []);
  const incidents: WatchdogIncident[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.ips')) continue;
    const file = path.join(folder, entry.name);
    try {
      const { size, mtimeMs } = await fs.stat(file);
      if (mtimeMs < from - 1000 || size > 8 * 1024 * 1024) continue;
      const incident = parseWatchdogReport(await fs.readFile(file, 'utf8'), deviceId, bundleId, from, until);
      if (incident) incidents.push(incident);
    } catch { /* Ignore unrelated and incomplete crash reports. */ }
  }
  return incidents;
}

async function collectWatchdog(deviceId: string, bundleId: string, from: number, until: number): Promise<IosResponsiveness['watchdog']> {
  if (process.platform !== 'darwin') return { reason: '系统诊断需要 macOS 和 iOS Simulator。' };
  const logDate = (time: number) => new Date(time).toISOString().slice(0, 19).replace('T', ' ') + '+0000';
  try { validateSimulatorId(deviceId); validateBundleId(bundleId); }
  catch { return { reason: '没有可用于确认系统诊断的 Simulator 和应用标识。' }; }
  const predicate = '(process IN {"SpringBoard", "runningboardd", "frontboard", "launchd_sim"})' +
    ` AND eventMessage CONTAINS[c] "${bundleId}" AND (eventMessage CONTAINS[c] "8badf00d" OR eventMessage CONTAINS "2343432205")`;
  const [logs, reports] = await Promise.all([
    xcrun(['simctl', 'spawn', deviceId, 'log', 'show', '--style', 'ndjson', '--info', '--start', logDate(from),
      '--end', logDate(until + 1000), '--predicate', predicate], 12000)
      .then(output => parseWatchdogLog(output, bundleId, from, until)).catch(() => undefined),
    readReports(deviceId, bundleId, from, until)
  ]);
  const incidents = mergeWatchdogIncidents([...(logs ?? []), ...reports]);
  if (!logs && !incidents.length) return { reason: '无法读取本次 Simulator 系统日志或确认 Watchdog 终止。' };
  return { count: incidents.length, incidents: incidents.slice(0, 100), ...(logs ? {} : { partial: true }) };
}

export async function collectResponsiveness(deviceId: string, bundleId: string, from: string, until: string,
  finishTrace?: () => Promise<Pick<IosResponsiveness, 'hangs' | 'hitches'>>): Promise<IosResponsiveness> {
  const missing = { reason: '目标应用没有进入 Instruments 采样阶段。' };
  const [watchdog, trace] = await Promise.all([
    collectWatchdog(deviceId, bundleId, Date.parse(from), Date.parse(until)),
    finishTrace ? finishTrace() : { hangs: missing, hitches: missing }
  ]);
  return { watchdog, ...trace };
}
