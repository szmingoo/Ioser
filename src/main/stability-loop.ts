import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWrite } from './atomic-write';
import { redact } from './domain';
import { readDeviceLogs, screenshot } from './ios';
import { captureUiSnapshot } from './ios-ui';
import { PerformanceMonitor } from './performance';
import { processIdentities, readPerformance } from './performance-probe';
import { playRegressionScript, type TimedStep } from './regression-execution';
import { regressionClient } from './regression-recorder';
import { validateRegressionYaml } from './regression-yaml';
import { collectResponsiveness } from './responsiveness';
import { startResponsivenessTrace } from './responsiveness-trace';
import type { Device, StabilitySession } from '../shared/types';
import type { StabilityLoopEvidence, StabilityLoopInput, StabilityLoopRecord, StabilityLoopRound } from '../shared/stability-loop';

export function validateStabilityLoop(input: StabilityLoopInput) {
  if (!input || typeof input !== 'object') throw new Error('稳定性测试配置无效。');
  if (input.mode === 'exploration') {
    if (!input.options || !Number.isInteger(input.options.minutes) || input.options.minutes < 1 || input.options.minutes > 1440) throw new Error('运行时间须为 1–1440 分钟。');
    return;
  }
  if (input.mode !== 'script' || typeof input.scriptId !== 'string' || !input.scriptId) throw new Error('请选择已同步的录制脚本。');
  if (!Number.isInteger(input.rounds) || input.rounds < 1 || input.rounds > 500) throw new Error('循环次数须为 1–500 的整数。');
  if (!Number.isInteger(input.settleSeconds) || input.settleSeconds < 0 || input.settleSeconds > 300) throw new Error('轮末等待须为 0–300 秒。');
  if (input.successText !== undefined && (typeof input.successText !== 'string' || input.successText.length > 300)) throw new Error('轮末检查文字最多 300 个字符。');
  if (input.timing && (!Number.isInteger(input.timing.from) || !Number.isInteger(input.timing.to) || input.timing.from < 1 || input.timing.to < input.timing.from)) throw new Error('请填写有效的计时起止步骤。');
}

type Playback = { mode: 'script'; baseUrl: string; timeout: number; load: () => Promise<{ yaml: string; revision: string }> };
type Exploration = { mode: 'exploration'; run: (signal: AbortSignal, phase: (phase: 'login' | 'running') => void) => Promise<StabilitySession> };
type Active = { record: StabilityLoopRecord; abort: AbortController; done?: Promise<void>; finishTrace?: ReturnType<typeof startResponsivenessTrace> };

export class StabilityLoops {
  private root: string;
  private records = new Map<string, StabilityLoopRecord>();
  private active?: Active;
  private monitor: PerformanceMonitor;

  constructor(private dataPath: string, private notify: (record: StabilityLoopRecord) => void) {
    this.root = path.join(dataPath, 'stability-loops');
    this.monitor = new PerformanceMonitor(this.root, dataPath, () => undefined, readPerformance, 2000, true);
    for (const item of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!item.isDirectory() || !/^[\da-f-]{36}$/i.test(item.name)) continue;
      try {
        const record: StabilityLoopRecord = JSON.parse(fs.readFileSync(path.join(this.root, item.name, 'run.json'), 'utf8'));
        if (record.id !== item.name || !Array.isArray(record.results)) continue;
        if (record.status === 'running') {
          Object.assign(record, { status: 'interrupted', finishedAt: new Date().toISOString(), currentRound: undefined, message: '上次测试因 Ioser 退出而中断。已保留保存的结果。' });
          this.save(record);
        }
        this.records.set(record.id, record);
      } catch { /* Other history remains available. */ }
    }
  }

  get busy() { return Boolean(this.active); }
  isUsingDevice(id: string) { return this.active?.record.deviceId.toLowerCase() === id.toLowerCase(); }
  list() { return [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)); }
  get(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Error('找不到这次稳定性测试。');
    return record;
  }
  performance(id: string) {
    const { performanceId } = this.get(id);
    return performanceId ? this.monitor.read(performanceId) : undefined;
  }
  evidence(id: string, index: number): StabilityLoopEvidence {
    const record = this.get(id);
    const round = record.results.find(item => item.index === index);
    if (!Number.isSafeInteger(index) || !round) throw new Error('找不到这轮测试。');
    const folder = path.join(this.directory(record), `round-${index}`);
    const image = round.evidence?.screenshot && fs.readFileSync(path.join(folder, 'failure.png'));
    return { screenshot: image ? 'data:image/png;base64,' + image.toString('base64') : undefined,
      log: round.evidence?.log ? fs.readFileSync(path.join(folder, 'failure.log'), 'utf8') : undefined };
  }
  private directory(record: StabilityLoopRecord) { return path.join(this.root, record.id); }
  private save(record: StabilityLoopRecord) { atomicWrite(path.join(this.directory(record), 'run.json'), JSON.stringify(record)); }

  start(input: StabilityLoopInput, device: Device, name: string, execution: Playback | Exploration, secrets: string[]) {
    validateStabilityLoop(input);
    if (input.mode !== execution.mode) throw new Error('稳定性测试模式与执行配置不符。');
    if (this.active) throw new Error('已有稳定性测试在运行。');
    const record: StabilityLoopRecord = {
      id: randomUUID(), mode: input.mode, name, deviceId: device.id, deviceLabel: device.label, packageName: input.packageName,
      startedAt: new Date().toISOString(), status: 'running', message: '正在准备测试…', results: [],
      ...(input.mode === 'script' ? { targetRounds: input.rounds } : { minutes: input.options.minutes })
    };
    const active: Active = { record, abort: new AbortController() };
    fs.mkdirSync(this.directory(record));
    try { record.performanceId = this.monitor.start(device, record.packageName).id; }
    catch { record.performanceError = '无法启动 CPU 和 RSS 采样。'; }
    try { this.save(record); }
    catch (error) { this.monitor.stopActive(); throw error; }
    this.records.set(record.id, record);
    this.active = active;
    const login = input.mode === 'exploration' && input.options.login;
    const clean = (error: unknown) => redact(error instanceof Error ? error.message : String(error), login ? [...secrets, login.password, login.username] : secrets).slice(0, 4000);
    this.notify(record);
    active.done = this.run(active, input, execution, clean);
    return record;
  }

  async stop(id?: string) {
    const active = this.active;
    if (!active || (id !== undefined && active.record.id !== id)) return;
    active.abort.abort();
    await active.done;
  }

  private async run(active: Active, input: StabilityLoopInput, execution: Playback | Exploration, clean: (error: unknown) => string) {
    const { record, abort } = active, signal = abort.signal;
    let outcome: StabilityLoopRecord['status'] = 'completed';
    try {
      if (input.mode === 'script' && execution.mode === 'script') await this.replay(active, input, execution, signal, clean);
      else if (execution.mode === 'exploration') await this.explore(record, execution, signal, clean);
      if (signal.aborted) outcome = 'stopped';
      record.message = signal.aborted ? '已停止，已保存现有结果。' : record.message;
    } catch (error) {
      outcome = signal.aborted ? 'stopped' : 'failed';
      record.message = signal.aborted ? '已停止，已保存现有结果。' : clean(error);
    } finally {
      const finishedAt = new Date().toISOString();
      if (record.performanceId) {
        try { record.performanceError = this.monitor.stop(record.performanceId).error; }
        catch (error) { record.performanceError = clean(error); }
      }
      delete record.currentRound;
      if (record.mode === 'script') {
        const message = record.message;
        record.message = '正在汇总 iOS 系统无响应和动画卡顿数据…';
        this.notify(record);
        record.responsiveness = await collectResponsiveness(record.deviceId, record.packageName, record.startedAt, finishedAt, active.finishTrace);
        record.message = message;
      }
      record.finishedAt = finishedAt;
      record.status = outcome;
      this.active = undefined;
      try { this.save(record); } catch { record.message += ' 运行结果暂时无法写入磁盘。'; }
      this.notify(record);
    }
  }

  private async replay(active: Active, input: Extract<StabilityLoopInput, { mode: 'script' }>, playback: Playback, signal: AbortSignal, clean: (error: unknown) => string) {
    const { record } = active;
    signal.throwIfAborted();
    const file = await new Promise<Awaited<ReturnType<Playback['load']>>>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void Promise.resolve().then(playback.load).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
    signal.throwIfAborted();
    const script = validateRegressionYaml(file.yaml);
    if (input.timing && input.timing.to > script.tasks.reduce((total, task) => total + task.flow.length, 0)) throw new Error('计时区间超出脚本步骤数。');
    record.revision = file.revision;
    for (let index = 1; index <= input.rounds; index++) {
      signal.throwIfAborted();
      record.currentRound = index;
      record.message = `正在执行第 ${index} 轮…`;
      const started = Date.now();
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(playback.timeout + input.settleSeconds * 1000)]);
      const steps: TimedStep[] = [];
      const round: StabilityLoopRound = { index, elapsedMs: 0, status: 'passed', message: '回放通过。' };
      let client: Awaited<ReturnType<typeof regressionClient>> | undefined;
      try {
        client = await regressionClient(playback.baseUrl, record.deviceId, deadline);
        // Activate/launch the app on every round: WDA only brings the app to the
        // foreground when the session is created with a bundleId. Scripts that end
        // by logging out or exiting the app otherwise leave later rounds with no
        // foreground app, failing the round-end check and aborting the loop.
        await client.connect(record.packageName);
        if (index === 1) active.finishTrace = startResponsivenessTrace(record.deviceId, record.packageName);
        await playRegressionScript(client, script, deadline, step => steps.push(step), message => { record.message = clean(`第 ${index} 轮 · ${message}`); });
        record.message = `第 ${index} 轮回放完成，正在检查结果和采样…`;
        await delay(input.settleSeconds * 1000, undefined, { signal: deadline });
        const appState = await client.session<number>('/wda/apps/state', 'POST', { bundleId: record.packageName });
        if (appState < 2) throw new Error('轮末检查时目标应用已退出。');
        if (input.successText?.trim()) {
          const app = await client.request<{ bundleId?: string }>('/wda/activeAppInfo');
          if (app.bundleId !== record.packageName) throw new Error('轮末检查时目标应用已离开前台。');
          const snapshot = await captureUiSnapshot(client);
          const expected = input.successText.trim();
          if (!snapshot.nodes.some(node => node.text.includes(expected) || node.description.includes(expected))) throw new Error(`轮末检查未找到「${expected}」。`);
        }
        if (input.timing) round.timingMs = steps[input.timing.to - 1].endedAt - steps[input.timing.from - 1].startedAt;
        try {
          const reading = await readPerformance(this.dataPath, record.deviceId, record.packageName, signal);
          if (!reading.processCount || reading.incomplete) round.sampleError = '采样时应用进程不可用或不完整。';
          else { round.rssMb = reading.rssKb / 1024; round.processes = processIdentities(reading); }
        } catch (error) { signal.throwIfAborted(); round.sampleError = clean(error); }
      } catch (error) {
        round.status = signal.aborted ? 'cancelled' : 'failed';
        round.message = signal.aborted ? '本轮已取消。' : clean(error);
        const failed = steps.find(step => step.status === 'failed');
        if (failed && !signal.aborted) round.message = clean(`${failed.task} · 第 ${failed.index + 1} 步 ${failed.name}：${round.message}`);
        if (!signal.aborted) await this.saveFailure(record, round, clean);
      } finally { await client?.destroy().catch(() => undefined); }
      round.elapsedMs = Date.now() - started;
      record.results.push(round);
      this.save(record);
      signal.throwIfAborted();
      if (round.status === 'failed') throw new Error(`第 ${index} 轮失败。${round.message}`);
    }
    record.message = '已完成全部循环。';
  }

  private async explore(record: StabilityLoopRecord, execution: Exploration, signal: AbortSignal, clean: (error: unknown) => string) {
    const started = Date.now();
    const result = await execution.run(signal, phase => { record.message = phase === 'login' ? '正在自动登录被测应用…' : '正在运行 WDA 探索…'; });
    record.responsiveness = result.responsiveness;
    record.exploration = { id: result.id, events: result.steps, appExits: result.crashCount, timeouts: result.anrCount,
      ruleFailures: result.ruleFailures + result.ruleErrors, loginStatus: result.loginResult?.status, figmaCoverage: result.figmaCoverage };
    const failed = result.status === 'failed' || Boolean(result.crashCount || result.anrCount || result.ruleFailures || result.ruleErrors);
    const round: StabilityLoopRound = { index: 1, elapsedMs: Date.now() - started, status: signal.aborted ? 'cancelled' : failed ? 'failed' : 'passed',
      message: clean(result.error || result.finishReason || 'WDA 探索已结束。') };
    if (failed && !signal.aborted) {
      round.message = result.error ? round.message : 'WDA 发现应用意外退出、操作超时或业务规则失败。';
      const loginVerified = ['submitted', 'skipped'].includes(result.loginResult?.status || '');
      await this.saveFailure(record, round, clean, result.logs, !loginVerified);
    }
    record.results.push(round);
    if (failed && !signal.aborted) throw new Error(round.message);
    record.message = round.message;
  }

  private async saveFailure(record: StabilityLoopRecord, round: StabilityLoopRound, clean: (error: unknown) => string, engineLogs: string[] = [], skipScreenshot = false) {
    const folder = path.join(this.directory(record), `round-${round.index}`);
    try { fs.mkdirSync(folder); } catch { return; }
    const evidence: NonNullable<StabilityLoopRound['evidence']> = {};
    const saveImage = skipScreenshot ? undefined : screenshot(this.dataPath, record.deviceId).then(image => {
      fs.writeFileSync(path.join(folder, 'failure.png'), image); evidence.screenshot = true;
    }).catch(() => undefined);
    const logs = await readDeviceLogs(this.dataPath, record.deviceId, 'recent').then(log => log.text.split(/\r?\n/)
      .filter(line => line.includes(record.packageName)).slice(-100)).catch(() => []);
    if (engineLogs.length || logs.length) try {
      fs.writeFileSync(path.join(folder, 'failure.log'), [...engineLogs.slice(-100), ...logs].map(clean).join('\n')); evidence.log = true;
    } catch { /* Keep the diagnosis even when the log cannot be stored. */ }
    await saveImage;
    round.evidence = evidence;
  }
}
