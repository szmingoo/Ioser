import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { xcrun } from './native';
import { parseLaunchctlPids } from './performance-probe';
import type { IosResponsiveness } from '../shared/responsiveness';

type TraceMetrics = Pick<IosResponsiveness, 'hangs' | 'hitches'>;
type Xml = { ':@'?: Record<string, string>; '#text'?: string } & Record<string, unknown>;
const parser = new XMLParser({ preserveOrder: true, ignoreAttributes: false, parseTagValue: false, processEntities: false });
const children = (node: Xml | undefined, tag: string): Xml[] => (node?.[tag] as Xml[] | undefined) ?? [];
const element = (nodes: Xml[], tag: string) => nodes.find(node => tag in node);
const text = (nodes: Xml[]) => nodes.find(node => '#text' in node)?.['#text'];
const value = (nodes: Xml[], tag: string) => text(children(element(nodes, tag), tag));
const attr = (node: Xml | undefined, name: string) => node?.[':@']?.[`@_${name}`];
const tagName = (node: Xml) => Object.keys(node).find(key => key !== ':@') ?? '';

export function traceDescription(xml: string) {
  const toc = children(element(parser.parse(xml), 'trace-toc'), 'trace-toc');
  const run = children(element(toc, 'run'), 'run');
  const info = children(element(run, 'info'), 'info');
  const summary = children(element(info, 'summary'), 'summary');
  const data = children(element(run, 'data'), 'data');
  return { seconds: Number(value(summary, 'duration')), schemas: [...new Set(data.flatMap(table => {
    const schema = attr(table, 'schema');
    return schema && /^[\w.-]+$/.test(schema) ? [schema] : [];
  }))] };
}

const parseNumber = (input: string | undefined) => input !== undefined && /^\d+$/.test(input) ? Number(input) : NaN;
type TraceInterval = { start: number; end: number };

export function traceIntervals(xml: string, pid: number): TraceInterval[] | undefined {
  const result = children(element(parser.parse(xml), 'trace-query-result'), 'trace-query-result');
  const tables = result.filter(node => 'node' in node);
  if (!tables.length) return;
  const intervals = new Map<string, TraceInterval>();
  for (const node of tables) {
    const rows = tableIntervals(children(node, 'node'), pid);
    if (!rows) return;
    for (const row of rows) intervals.set(`${row.start}:${row.end}`, row);
  }
  return [...intervals.values()];
}

function tableIntervals(table: Xml[], pid: number): TraceInterval[] | undefined {
  const schema = children(element(table, 'schema'), 'schema');
  const columns = schema.filter(node => 'col' in node).map(node => {
    const column = children(node, 'col');
    return { name: value(column, 'mnemonic'), type: value(column, 'engineering-type') };
  });
  const startIndex = columns.findIndex(column => column.type === 'start-time');
  const hitchDuration = columns.findIndex(column => column.name === 'hitch-duration' && column.type === 'duration');
  const durationIndex = hitchDuration >= 0 ? hitchDuration : columns.findIndex(column => column.type === 'duration' && column.name === 'duration');
  const processIndex = columns.findIndex(column => column.type === 'process' || column.type === 'pid');
  const systemIndex = columns.findIndex(column => column.name === 'is-system' && column.type === 'boolean');
  if (startIndex < 0 || durationIndex < 0 || processIndex < 0) return;

  const definitions = new Map<string, Xml>();
  function index(node: Xml) {
    const id = attr(node, 'id');
    if (id !== undefined) definitions.set(id, node);
    for (const child of children(node, tagName(node))) if (!('#text' in child)) index(child);
  }
  const resolved = (node: Xml | undefined) => {
    const reference = attr(node, 'ref');
    return reference === undefined ? node : definitions.get(reference);
  };
  const contents = (node: Xml | undefined) => node && text(children(node, tagName(node)));
  const read = (node: Xml | undefined) => contents(resolved(node));
  const intervals: TraceInterval[] = [];
  for (const entry of table) {
    const row = children(entry, 'row');
    if (!row.length) continue;
    row.forEach(index);
    if (systemIndex >= 0 && /^(?:1|true|yes)$/i.test(read(row[systemIndex]) ?? '')) continue;
    const owner = resolved(row[processIndex]);
    const nestedPid = read(element(children(owner, 'process'), 'pid'));
    const ownerPid = parseNumber(nestedPid ?? contents(owner) ?? attr(owner, 'fmt')?.match(/\((\d+)\)$/)?.[1]);
    if (!Number.isSafeInteger(ownerPid)) return;
    if (ownerPid !== pid) continue;
    const start = parseNumber(read(row[startIndex]));
    const duration = parseNumber(read(row[durationIndex]));
    if (!Number.isSafeInteger(start + duration) || duration <= 0) return;
    intervals.push({ start, end: start + duration });
  }
  return intervals;
}

export function sampledHitches(intervals: TraceInterval[], sampleSeconds: number): TraceMetrics['hitches'] {
  const limit = sampleSeconds * 1e9;
  const observed = intervals.filter(item => item.start < limit).sort((a, b) => a.start - b.start);
  let end = 0, duration = 0;
  for (const item of observed) {
    const clipped = Math.min(item.end, limit);
    duration += Math.max(0, clipped - Math.max(item.start, end));
    end = Math.max(end, clipped);
  }
  return { count: observed.length, sampleSeconds, hitchMs: duration / 1e6, msPerSecond: duration / 1e6 / sampleSeconds };
}

function noTrace(reason: string): TraceMetrics { return { hangs: { reason }, hitches: { reason } }; }

async function exportTrace(file: string, pid: number): Promise<TraceMetrics> {
  const args = ['xctrace', 'export', '--input', file];
  const { seconds, schemas } = traceDescription(await xcrun([...args, '--toc'], 12000));
  if (!Number.isFinite(seconds) || seconds <= 0) return noTrace('Instruments 未记录到有效的采样时长。');
  const preferred = ['hitches', 'animation-hitches', 'animation-hitch', 'hitch'];
  const hitchSchemas = [...preferred.filter(name => schemas.includes(name)),
    ...schemas.filter(name => !preferred.includes(name) && /hitch/i.test(name) && !/summary|risk|stat|config/i.test(name))];
  const hangSchemas = ['hangs', 'potential-hangs'].filter(name => schemas.includes(name));
  const read = async (names: string[]) => {
    // A trace can expose several views of the same events. Use the first compatible table.
    for (const name of names.slice(0, 3)) {
      const xpath = `/trace-toc/run[@number="1"]/data/table[@schema="${name}"]`;
      const xml = await xcrun([...args, '--xpath', xpath], 10000).catch(() => '');
      const rows = traceIntervals(xml, pid);
      if (rows) return rows;
    }
  };
  const [hitches, hangs] = await Promise.all([read(hitchSchemas), read(hangSchemas)]);
  const hangDurations = hangs?.map(hang => (Math.min(hang.end, seconds * 1e9) - hang.start) / 1e6).filter(ms => ms >= 250);
  return {
    hangs: hangDurations ? { count: hangDurations.length, sampleSeconds: seconds, longestMs: hangDurations.reduce((max, ms) => Math.max(max, ms), 0) }
      : { reason: '当前 Instruments 录制没有可读取的目标应用 Hang 数据。' },
    hitches: hitches ? sampledHitches(hitches, seconds)
      : { reason: '当前 Instruments 录制没有可读取的目标应用动画卡顿数据。' }
  };
}

const sampleSeconds = 60;

function recordTrace(args: string[]) {
  const child: ChildProcess = spawn('/usr/bin/xcrun', args, { stdio: 'ignore', env: { ...process.env, LC_ALL: 'C' } });
  let force: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (force || child.exitCode !== null || child.signalCode !== null) return;
    if (child.kill('SIGINT')) force = setTimeout(() => child.kill('SIGKILL'), 8000);
  };
  const deadline = setTimeout(stop, (sampleSeconds + 10) * 1000);
  const ended = new Promise<boolean>(resolve => {
    child.once('error', () => resolve(false));
    child.once('close', (code, signal) => resolve(code === 0 || signal === 'SIGINT' || code === 130));
  }).finally(() => { clearTimeout(deadline); clearTimeout(force); });
  return { stop, ended };
}

export function startResponsivenessTrace(deviceId: string, bundleId: string) {
  if (process.platform !== 'darwin') return async () => noTrace('Instruments 需要 macOS 和 Xcode。');
  const setup = new AbortController();
  let directory: string | undefined;
  let current: ReturnType<typeof recordTrace> | undefined;
  const recording = (async () => {
    const [templates, processes] = await Promise.all([
      xcrun(['xctrace', 'list', 'templates'], 8000, setup.signal),
      xcrun(['simctl', 'spawn', deviceId, 'launchctl', 'list'], 4000, setup.signal)
    ]);
    const names = templates.split(/\r?\n/).map(line => line.trim());
    const available = ['Hangs and Hitches', 'Animation Hitches', 'Hitches', 'Time Profiler'].filter(name => names.includes(name));
    const pids = parseLaunchctlPids(processes, bundleId);
    if (!available.length || pids.length !== 1) return noTrace('当前 Xcode 没有响应性采集模板，或无法定位被测应用进程。');
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ioser-instruments-'));
    for (const [index, template] of available.entries()) {
      if (setup.signal.aborted) break;
      const file = path.join(directory, `responsiveness-${index}.trace`);
      current = recordTrace(['xctrace', 'record', '--template', template, '--device', deviceId,
        '--attach', String(pids[0]), '--no-prompt', '--time-limit', `${sampleSeconds}s`, '--output', file]);
      if (await current.ended) return await exportTrace(file, pids[0]);
    }
    return noTrace('当前 Simulator 无法完成 Instruments 录制。');
  })().catch(() => noTrace(setup.signal.aborted ? '本次测试结束前没有取得可用的 Instruments 数据。' : 'Xcode 未能启动或导出 Instruments 采样。'));
  return async (): Promise<TraceMetrics> => {
    setup.abort();
    current?.stop();
    try {
      return await recording;
    }
    finally { if (directory) await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined); }
  };
}
