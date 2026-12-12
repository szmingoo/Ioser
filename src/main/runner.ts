import { fork, execFile, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { redact } from './domain';
import { writeReports, retainedRuns, cleanOldReports } from './reports';
import { screenshot } from './ios';
import { deviceWdaUrl } from './ios';
import { WdaClient } from './wda';
import type { VisualSnapshot } from './visual-window';
import type { Store } from './store';
import type { Run, TestCase, Settings } from '../shared/types';
import { openWeakNetwork } from './weak-network';

export class Runner {
  active?: Run;
  children = new Set<ChildProcess>();
  cancelled = false;
  completion?: Promise<void>;
  private lastCheckpoint = 0;
  constructor(private store: Store, private deviceDataPath: string, private workerPath: string, private notify: (run: Run) => void, private persist?: (run: Run) => Promise<void>) {}
  private update(forceSave = false) {
    const run = this.active!;
    if (forceSave || Date.now() - this.lastCheckpoint >= 500) {
      this.lastCheckpoint = Date.now();
      try { delete run.persistenceWarning; this.store.save(); }
      catch { run.persistenceWarning = '工作区记录暂时无法保存。请检查数据目录的占用情况和写入权限。'; }
    }
    this.notify(run);
    return !run.persistenceWarning;
  }
  log(message: string, settings: Settings) {
    if (!this.active) return;
    this.active.logs.push(`${new Date().toLocaleTimeString('zh-CN', { hour12: false })}  ${redact(message, [settings.model.apiKey])}`);
    if (this.active.logs.length > 600) this.active.logs.splice(0, this.active.logs.length - 600);
    this.update();
  }
  start(cases: TestCase[], deviceIds: string[], kind: 'single' | 'batch', onView?: (view: VisualSnapshot) => void, packageName = this.store.settings.packageName, weakNetworkProfile?: Run['weakNetworkProfile'], weakNetworkAddress?: string): Run {
    if (this.active) throw new Error('已有测试正在执行，请先停止或等待完成。');
    const run: Run = { id: randomUUID(), kind, ...(weakNetworkProfile && { weakNetworkProfile }), startedAt: new Date().toISOString(), deviceIds, status: 'running', results: deviceIds.flatMap(deviceId => cases.map(c => ({ ...c, deviceId, status: 'pending' as const }))), logs: [] };
    if (weakNetworkProfile && weakNetworkAddress) {
      run.weakNetworkEvidence = { address: weakNetworkAddress, packageName, setup: 'applying', restoration: 'pending' };
    }
    this.active = run; this.cancelled = false;
    this.store.runs.unshift(run); this.update(true);
    const { textModel, ...executionSettings } = this.store.settings;
    this.completion = this.executeWithNetwork(cases, { ...structuredClone(executionSettings), packageName }, onView).then(() => {
      run.status = this.cancelled ? 'cancelled' : 'completed';
      run.finishedAt = new Date().toISOString();
    }).catch(error => {
      run.error = [run.error, String(error.message)].filter(Boolean).join('\n'); run.status = 'failed';
      for (const result of run.results) if (['pending', 'running'].includes(result.status)) result.status = 'skipped';
      run.finishedAt = new Date().toISOString();
    }).then(() => this.finish(run)).finally(() => { this.active = undefined; });
    return run;
  }
  private async executeWithNetwork(cases: TestCase[], settings: Settings, onView?: (view: VisualSnapshot) => void) {
    const run = this.active!;
    const evidence = run.weakNetworkEvidence;
    if (!run.weakNetworkProfile || !evidence) return this.execute(cases, settings, onView);
    let network: ReturnType<typeof openWeakNetwork>;
    try { network = openWeakNetwork(evidence.address, run.weakNetworkProfile); }
    catch (error) {
      evidence.setup = 'failed';
      evidence.restoration = 'unverified';
      throw error;
    }
    let closing = false;
    let interrupted = false;
    void network.exited.then(async () => {
      if (closing) return;
      interrupted = true;
      this.cancelled = true;
      await Promise.all([...this.children].map(child => this.kill(child)));
    });
    try {
      await network.ready;
      evidence.setup = 'applied';
      this.log(`已核实弱网规则，目标地址 ${evidence.address}`, settings);
      await this.execute(cases, settings, onView);
      if (interrupted) throw new Error('弱网会话中断，已停止测试。');
    } catch (error) {
      if (evidence.setup === 'applying') evidence.setup = 'failed';
      throw error;
    } finally {
      closing = true;
      const restored = await network.close();
      evidence.restoration = restored ? 'restored' : 'unverified';
      if (restored) this.log('已核实本次弱网规则已移除。', settings);
      else run.error = '无法核实弱网规则恢复，请检查 macOS 网络状态及授权。';
    }
  }
  private async execute(cases: TestCase[], settings: Settings, onView?: (view: VisualSnapshot) => void) {
    const run = this.active!;
    const queue = [...run.deviceIds];
    await Promise.all(Array.from({ length: Math.min(settings.maxConcurrency, queue.length) }, async () => {
      while (queue.length && !this.cancelled) {
        const deviceId = queue.shift()!;
        await this.executeDevice(run, cases, deviceId, settings, onView);
      }
    }));
    for (const result of run.results) if (result.status === 'pending') result.status = 'skipped';
  }
  private async finish(run: Run) {
    try { await this.persist?.(run); }
    catch (error: any) { run.error = [run.error, `写入数据库失败：${error.message}。重新连接数据库后会自动重试。`].filter(Boolean).join('\n'); }
    try { writeReports(this.store.dataPath, run); }
    catch { run.error = [run.error, '汇总报告写入失败，请检查数据目录。'].filter(Boolean).join('\n'); }
    const before = [...this.store.runs];
    const kept = retainedRuns(before, this.store.project.cases.map(c => c.id));
    this.store.runs = before.filter(r => kept.some(k => k.id === r.id) || this.store.pendingRunIds.includes(r.id));
    if (!this.update(true)) { this.store.runs = before; return; }
    try { cleanOldReports(this.store.dataPath, before, this.store.runs); } catch { /* An open report can be removed during later cleanup. */ }
  }
  private async executeDevice(run: Run, cases: TestCase[], deviceId: string, settings: Settings, onView?: (view: VisualSnapshot) => void) {
    const reportDir = path.join(this.store.dataPath, 'reports', run.id, createHash('sha256').update(deviceId).digest('hex').slice(0, 16));
    fs.mkdirSync(reportDir, { recursive: true });
    for (const testCase of cases) {
      if (this.cancelled) break;
      const result = run.results.find(r => r.id === testCase.id && r.deviceId === deviceId)!;
      result.status = 'running'; result.startedAt = new Date().toISOString();
      result.progress = { phase: 'preparing', message: '正在启动执行进程…' };
      this.log(`[${deviceId}] 开始执行用例 #${testCase.id}`, settings);
      await new Promise<void>(resolve => {
        let gotResult = false;
        let timedOut = false;
        let sessionId: string | undefined;
        const child = fork(this.workerPath, [], { execPath: process.execPath, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, cwd: reportDir, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
        this.children.add(child);
        const timer = setTimeout(() => { timedOut = true; void this.kill(child); }, settings.caseTimeout * 1000);
        child.on('message', (message: any) => {
          if (message.type === 'wda-session' && typeof message.sessionId === 'string') sessionId = message.sessionId;
          if (message.type === 'log') this.log(`[${deviceId} / #${testCase.id}] ${message.message}`, settings);
          if (message.type === 'progress' && result.status === 'running') {
            result.progress = { ...message.progress, message: redact(message.progress.message, [settings.model.apiKey]) };
            this.update();
          }
          if (message.type === 'result') {
            gotResult = true;
            Object.assign(result, { status: message.status === 'passed' ? 'passed' : 'failed', error: message.error, report: message.report, screenshot: message.screenshot });
            if (message.view && !timedOut && !this.cancelled) onView?.(message.view);
          }
        });
        child.stdout?.on('data', chunk => this.log(`[${deviceId}] ${String(chunk).trim().slice(0, 2000)}`, settings));
        child.stderr?.on('data', chunk => this.log(`[${deviceId}] ${String(chunk).trim().slice(0, 2000)}`, settings));
        child.on('error', error => { result.error = error.message; });
        child.once('close', async () => {
          clearTimeout(timer); this.children.delete(child);
          if (sessionId && (!gotResult || timedOut || this.cancelled)) {
            try { const client = new WdaClient(deviceWdaUrl(this.deviceDataPath, deviceId)); client.sessionId = sessionId; await client.destroy(); }
            catch { /* WDA or the simulator may already have stopped. */ }
          }
          if (this.cancelled) { result.status = 'cancelled'; result.error = '用户已停止执行。'; }
          else if (timedOut) { result.status = 'failed'; result.error = `执行超过 ${settings.caseTimeout} 秒，已终止本条用例。`; }
          else if (!gotResult) { result.status = 'failed'; result.error ||= '执行进程异常退出，请查看日志。'; }
          if (!result.report) {
            const report = path.join(reportDir, 'report', `case-${testCase.id}.html`);
            if (fs.existsSync(report)) result.report = report;
          }
          if (!result.screenshot && (timedOut || this.cancelled)) {
            try { const image = await screenshot(this.deviceDataPath, deviceId); result.screenshot = path.join(reportDir, `case-${testCase.id}.png`); fs.writeFileSync(result.screenshot, image); } catch { /* Summary report still contains the failure details. */ }
          }
          result.finishedAt = new Date().toISOString();
          this.log(`[${deviceId}] 用例 #${testCase.id}：${result.status}${result.error ? ' — ' + result.error : ''}`, settings);
          resolve();
        });
        child.send({ testCase, settings, deviceId, deviceDataPath: this.deviceDataPath, reportDir, captureView: !!onView });
      });
      if (!settings.continueOnFailure && (result.status as string) === 'failed') {
        for (const queued of run.results) if (queued.deviceId === deviceId && queued.status === 'pending') queued.status = 'skipped';
        this.update();
        break;
      }
    }
  }
  private kill(child: ChildProcess): Promise<void> {
    return new Promise(resolve => {
      if (!child.pid || child.exitCode !== null) return resolve();
      if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve());
      else { child.kill('SIGKILL'); resolve(); }
    });
  }
  async stop() { if (!this.active) return; this.cancelled = true; await Promise.all([...this.children].map(child => this.kill(child))); await this.completion; }
}
