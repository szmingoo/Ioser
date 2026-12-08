import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { WdaClient } from './wda';
import { deviceWdaUrl, screenshot } from './ios';
import { validateBundleId } from './apps';
import { parseRules, element, swipe, executeExploreAction } from './stability-engine';
import { captureUiSnapshot, type UiSnapshot } from './ios-ui';
import { LoginGuide, LoginScreen } from './login-guide';
import { CrudGuide } from './crud-guide';
import { ExplorationGraph, snapshotKey, exploredControlKey, describeAction } from './exploration';
import { RuleScheduler, snapshotContains, preconditionsSatisfied } from './rule-scheduler';
import { writeStabilityReport, traceRecords, logTail, type GraphData, type RuleStatistics, type TraceEvent } from './stability-report';
import { restoreEvidence } from './stability-history';
import { PerformanceMonitor } from './performance';
import { FigmaCoverage } from './figma-coverage';
import { figmaScope } from './figma-catalog';
import { explorationStillEvents, explorationCrudLabels, validExplorationLogin } from '../shared/exploration';
import { redact } from './domain';
import { atomicWrite } from './atomic-write';
import { collectResponsiveness } from './responsiveness';
import { startResponsivenessTrace } from './responsiveness-trace';
import type { Device, StabilityOptions, StabilitySession, StabilityState, StabilitySummary, StabilityUpdate } from '../shared/types';

const validId = (id: string) => /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
const live = (status: StabilitySummary['status']) => ['starting', 'running', 'stopping'].includes(status);
type Dependencies = { capture?: typeof screenshot; client?: (baseUrl: string, signal: AbortSignal) => WdaClient; maxRecoveries?: number };
type Active = { summary: StabilitySummary; login?: StabilityOptions['login']; captureAllowed: boolean; onPhase?: (phase: 'login' | 'running') => void; controller: AbortController; completion?: Promise<void>; stopped: boolean; graph: ExplorationGraph; rules: RuleStatistics[]; sequence: number; screenshots: number; controls: Set<string> };
const loginSecrets = (login: Active['login']) => login ? [login.password, login.username].sort((a, b) => b.length - a.length) : [];
const evidenceTextKeys = new Set(['title', 'label', 'detail', 'text', 'name', 'ruleName', 'expectedResource']);
const evidenceJson = (value: unknown, login: Active['login']) => JSON.stringify(value, (key, item) =>
  typeof item === 'string' && evidenceTextKeys.has(key) ? redact(item, loginSecrets(login)) : item);

export function validateStabilityOptions(value: StabilityOptions, requireLogin = true): StabilityOptions {
  if (!value || typeof value !== 'object') throw new Error('测试配置无效。');
  for (const [key, min, max] of [['minutes', value.exploratory === true ? 0 : 1, 1440], ['throttleMs', 50, 10000], ['maxEvents', 0, 10000000]] as const) {
    if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw new Error(`${key} 须为 ${min}–${max} 的整数。`);
  }
  if (typeof value.monitorPerformance !== 'boolean') throw new Error('性能采集选项无效。');
  if (value.takeScreenshots !== undefined && typeof value.takeScreenshots !== 'boolean') throw new Error('每步截图选项无效。');
  if (value.seed !== undefined && (!Number.isInteger(value.seed) || value.seed < 0 || value.seed > 0xffffffff)) throw new Error('随机种子须为 0–4294967295 的整数。');
  const result: StabilityOptions = { minutes: value.minutes, throttleMs: value.throttleMs, maxEvents: value.maxEvents, monitorPerformance: value.monitorPerformance, takeScreenshots: value.takeScreenshots ?? false, ...(value.seed === undefined ? {} : { seed: value.seed }) };
  if (value.exploratory === true) {
    result.exploratory = true;
    result.monitorPerformance = false;
    if (value.exerciseCrud !== undefined && typeof value.exerciseCrud !== 'boolean') throw new Error('新建、保存、编辑和删除选项无效。');
    if (value.exerciseCrud !== false) result.exerciseCrud = true;
    if (value.figmaLink !== undefined && typeof value.figmaLink !== 'string') throw new Error('Figma 链接无效。');
    if (value.figmaLink?.trim()) result.figmaLink = figmaScope(value.figmaLink).link;
    if (requireLogin) {
      if (!validExplorationLogin(value.login)) throw new Error('探索测试必须填写自动登录账号和密码。');
      result.login = { username: value.login.username.trim(), password: value.login.password };
    }
  }
  if (value.script) {
    if (typeof value.script.name !== 'string' || !/\.json$/i.test(value.script.name) || typeof value.script.content !== 'string' || Buffer.byteLength(value.script.content) > 1024 * 1024) throw new Error('请选择不超过 1 MB 的 JSON 规则文件。');
    const rules = parseRules(value.script.content);
    if (new Set(rules.map(rule => rule.name)).size !== rules.length) throw new Error('每条规则的 name 必须唯一。');
    result.script = { name: path.basename(value.script.name).slice(0, 160), content: value.script.content };
  }
  return result;
}

export class StabilityRunner {
  private directory: string;
  private summaries = new Map<string, StabilitySummary>();
  private current?: Active;
  private monitor: PerformanceMonitor;
  private capture: typeof screenshot;
  constructor(private dataPath: string, private notify: (update: StabilityUpdate) => void, private dependencies: Dependencies = {}) {
    this.capture = dependencies.capture || screenshot;
    this.directory = path.join(dataPath, 'stability'); fs.mkdirSync(this.directory, { recursive: true });
    this.monitor = new PerformanceMonitor(this.directory, dataPath, update => {
      const active = this.current;
      if (!active || active.summary.performanceId !== update.session.id) return;
      if (update.session.status === 'failed') active.summary.performanceError = update.session.error;
      this.notify({ session: this.publicSummary(active.summary), sample: update.sample, performance: update.session });
    });
    for (const id of fs.readdirSync(this.directory).filter(validId)) {
      try {
        const summary: StabilitySummary = JSON.parse(fs.readFileSync(path.join(this.directory, id, 'session.json'), 'utf8'));
        if (summary.id !== id) continue;
        delete summary.options.login;
        this.summaries.set(id, summary);
        if (live(summary.status)) {
          summary.status = 'interrupted'; summary.finishedAt = new Date().toISOString(); summary.error = '上次测试因程序退出而中断。已按实际操作轨迹恢复计数；状态图及前置条件累计仅保留最近检查点。';
          const ruleFile = path.join(this.folder(id), 'rules-statistics.json');
          try {
            const rules: RuleStatistics[] = fs.existsSync(ruleFile) ? JSON.parse(fs.readFileSync(ruleFile, 'utf8')) : [];
            restoreEvidence(summary, rules, traceRecords(this.folder(id)));
            fs.writeFileSync(ruleFile, JSON.stringify(rules));
          } catch (error: any) { summary.error += ` 恢复明细失败：${error.message}`; }
          summary.reportReady = false; summary.nativeReportReady = false;
        }
        summary.reportReady = fs.existsSync(path.join(this.folder(id), 'index.html')) && summary.reportReady;
        summary.nativeReportReady = fs.existsSync(path.join(this.folder(id), 'events.html')) && summary.nativeReportReady;
        if (!live(summary.status) && (!summary.reportReady || !summary.nativeReportReady)) try { this.report(summary); } catch (error: any) { summary.error = `${summary.error || ''} 报告恢复失败：${error.message}`.trim(); }
        this.save(summary);
      } catch { /* Other history remains readable if one session is damaged. */ }
    }
  }
  private publicSummary(summary: StabilitySummary) {
    const value = structuredClone(summary);
    if (value.options.script) value.options.script.content = '';
    delete value.options.login;
    return value;
  }
  get active() { return this.current && this.publicSummary(this.current.summary); }
  state(): StabilityState { return { activeId: this.current?.summary.id, sessions: [...this.summaries.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(summary => this.publicSummary(summary)), engine: { ready: process.platform === 'darwin', version: '1.2', ...(process.platform !== 'darwin' ? { error: '稳定性测试需要 macOS + Xcode Simulator。' } : {}) } }; }
  folder(id: string) {
    if (!validId(id) || !this.summaries.has(id)) throw new Error('稳定性测试记录不存在。');
    return path.join(this.directory, id);
  }
  read(id: string): StabilitySession {
    const directory = this.folder(id), summary = this.summaries.get(id)!;
    const logFile = path.join(directory, 'events.log');
    const session = { ...structuredClone(summary), logs: logTail(logFile).split('\n').filter(Boolean).slice(-400), ...(summary.performanceId ? { performance: this.monitor.read(summary.performanceId) } : {}) };
    if (session.options.login) session.options.login = undefined;
    return session;
  }
  reportFile(id: string, native = false) {
    const file = path.join(this.folder(id), native ? 'events.html' : 'index.html');
    if (!fs.existsSync(file) && !live(this.summaries.get(id)!.status)) this.report(this.summaries.get(id)!);
    if (!fs.existsSync(file)) throw new Error('报告尚未生成。');
    return file;
  }
  start(device: Device, packageName: string, options: StabilityOptions, figmaToken = '', purpose?: StabilitySummary['purpose'], onPhase?: Active['onPhase']): StabilitySession {
    if (this.current) throw new Error('已有稳定性测试在运行。');
    validateBundleId(packageName);
    const { login, ...validated } = validateStabilityOptions(options, purpose !== 'security');
    options = validated;
    // 安全扫描的运行检查复用探索引擎，但不做业务操作验证。
    if (purpose) delete options.exerciseCrud;
    if (options.figmaLink && !figmaToken) throw new Error('请先在 Figma 连接配置中保存访问令牌。');
    options.seed ??= randomBytes(4).readUInt32LE();
    const rules = options.script ? parseRules(options.script.content) : [];
    const summary: StabilitySummary = { id: randomUUID(), deviceId: device.id, deviceLabel: device.label, packageName, options, status: 'starting', startedAt: new Date().toISOString(), engineVersion: 'WDA Explorer 1.2', steps: 0, crashCount: 0, anrCount: 0, ruleExecutions: 0, ruleFailures: 0, ruleErrors: 0, stateCount: 0, transitionCount: 0, recoveryCount: 0, reportReady: false, nativeReportReady: false };
    if (purpose) summary.purpose = purpose;
    fs.mkdirSync(path.join(this.directory, summary.id, 'screenshots'), { recursive: true });
    this.summaries.set(summary.id, summary); this.save(summary);
    if (options.script) fs.writeFileSync(path.join(this.folder(summary.id), 'rules.json'), options.script.content);
    const active: Active = { summary, login, onPhase, captureAllowed: !login, controller: new AbortController(), stopped: false, graph: new ExplorationGraph(options.seed), sequence: 0, screenshots: 0, controls: new Set(), rules: rules.map(rule => ({ name: rule.name, kind: rule.kind || 'property', preconditions: 0, executed: 0, passes: 0, fails: 0, errors: 0, skipped: 0, interrupted: 0 })) };
    const modelFile = path.join(this.dataPath, 'stability-models', `${packageName}.json`);
    if (fs.existsSync(modelFile)) try {
      if (fs.statSync(modelFile).size > 20 * 1024 * 1024) throw new Error('探索模型超过 20 MB');
      active.graph.importReuse(JSON.parse(fs.readFileSync(modelFile, 'utf8')));
    } catch (error: any) { this.publish(summary, `历史探索模型未载入，本次重新学习：${error.message}`); }
    this.current = active;
    try { this.checkpoint(active); this.publish(summary, '正在连接 WDA…'); }
    catch (error) { this.current = undefined; throw error; }
    active.completion = this.execute(active, figmaToken).catch(error => {
      summary.status = 'failed'; summary.error = `测试收尾失败：${redact(String(error?.message || error), loginSecrets(active.login))}`; summary.finishedAt = new Date().toISOString();
      if (this.current === active) this.current = undefined;
      try { this.checkpoint(active); this.report(summary); this.publish(summary, summary.error); } catch { /* A full disk must not leave the runner permanently busy. */ }
    });
    return this.read(summary.id);
  }
  async stop(id: string) {
    this.folder(id);
    const active = this.current;
    if (active?.summary.id === id) {
      if (!active.stopped) {
        active.stopped = true; active.summary.status = 'stopping'; active.controller.abort();
        this.publish(active.summary, '正在停止并保存报告…');
      }
      await active.completion;
    }
    return this.read(id);
  }
  async stopActive() { if (this.current) await this.stop(this.current.summary.id); }
  async waitForCompletion(id: string) {
    this.folder(id);
    if (this.current?.summary.id === id) await this.current.completion;
    return this.publicSummary(this.summaries.get(id)!);
  }
  private save(summary: StabilitySummary) { atomicWrite(path.join(this.directory, summary.id, 'session.json'), JSON.stringify(summary)); }
  private publish(summary: StabilitySummary, message?: string) {
    const login = this.current?.summary === summary ? this.current.login : undefined;
    const logs = message ? [`${new Date().toISOString()}  ${redact(message, loginSecrets(login)).slice(0, 12000)}`] : [];
    if (logs.length) fs.appendFileSync(path.join(this.directory, summary.id, 'events.log'), logs[0] + '\n');
    this.save(summary); this.notify({ session: this.publicSummary(summary), logs });
  }
  private checkpoint(active: Active) {
    Object.assign(active.summary, active.graph.stats());
    const directory = this.folder(active.summary.id);
    for (const [name, value] of [['graph.json', active.graph.serialize()], ['rules-statistics.json', active.rules]] as const) {
      atomicWrite(path.join(directory, name), evidenceJson(value, active.login));
    }
    const modelDirectory = path.join(this.dataPath, 'stability-models'); fs.mkdirSync(modelDirectory, { recursive: true });
    const modelFile = path.join(modelDirectory, `${active.summary.packageName}.json`);
    atomicWrite(modelFile, JSON.stringify(active.graph.serializeReuse()));
  }
  private async trace(active: Active, value: Omit<TraceEvent, 'sequence' | 'at' | 'step'>, capture = false) {
    const s = active.summary;
    const event: TraceEvent = { ...value, sequence: ++active.sequence, at: new Date().toISOString(), step: value.phase === 'before' ? s.steps + 1 : s.steps, states: active.graph.stats().stateCount, transitions: active.graph.stats().transitionCount, controls: active.controls.size, executedRules: s.ruleExecutions };
    const issue = s.purpose === 'loop' && (event.type === 'app-exit' || event.outcome === 'failed' || event.outcome === 'error');
    if (capture && (s.options.takeScreenshots || issue) && active.captureAllowed) {
      try {
        const file = `screenshots/${String(event.sequence).padStart(7, '0')}.png`;
        const image = await this.capture(this.dataPath, s.deviceId);
        if (image.length < 24 || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('截图不是有效 PNG。');
        event.screenshotSize = { width: image.readUInt32BE(16), height: image.readUInt32BE(20) };
        fs.writeFileSync(path.join(this.folder(s.id), file), image);
        event.screenshot = file; active.screenshots++;
      } catch (error: any) {
        s.screenshotErrors = (s.screenshotErrors || 0) + 1;
        event.detail = `${event.detail || ''}\n截图失败：${String(error?.message || error)}`.trim();
        this.publish(s, `步骤截图未保存：${String(error?.message || error)}`);
      }
    }
    fs.appendFileSync(path.join(this.folder(s.id), 'steps.jsonl'), evidenceJson(event, active.login) + '\n');
  }
  private async execute(active: Active, figmaToken: string) {
    let finishTrace: ReturnType<typeof startResponsivenessTrace> | undefined;
    const s = active.summary, rules = s.options.script ? parseRules(s.options.script.content) : [];
    const scheduler = new RuleScheduler(s.options.seed!);
    let client: WdaClient | undefined;
    const signal = active.controller.signal;
    const crud = s.options.exerciseCrud ? new CrudGuide() : undefined;
    const login = active.login;
    const readUi = async () => {
      const snapshot = await captureUiSnapshot(client!, true);
      active.captureAllowed = !login || !new LoginScreen(snapshot).isLoginPage();
      return snapshot;
    };
    const guide = login && new LoginGuide(login.username, login.password, detail => {
      if (!detail.status) return;
      const reason = detail.reason && redact(detail.reason, loginSecrets(login));
      s.loginResult = { status: detail.status, ...(reason ? { reason } : {}) };
      const label = detail.status === 'submitted' ? '已登录' : detail.status === 'skipped' ? '已跳过' : '失败';
      this.publish(s, `自动登录：${label}${reason ? `（${reason}）` : ''}`);
    });
    const appStatus = async () => {
      const state = await client!.session<number>('/wda/apps/state', 'POST', { bundleId: s.packageName });
      if (state < 2) return 'exited';
      const app = state === 4 ? await client!.request<{ bundleId?: string }>('/wda/activeAppInfo') : undefined;
      return app?.bundleId === s.packageName ? 'foreground' : 'outside';
    };
    const restoreForeground = async () => {
      active.graph.boundary();
      await client!.session('/wda/apps/activate', 'POST', { bundleId: s.packageName });
      if (await appStatus() !== 'foreground') {
        await delay(250, undefined, { signal });
        if (await appStatus() !== 'foreground') throw new Error('目标应用未进入前台，停止测试以保护系统界面或其他应用。');
      }
      s.foregroundRecoveries = (s.foregroundRecoveries || 0) + 1;
      await this.trace(active, { type: 'guard', title: '前台保护：已切回目标应用', outcome: 'recovered' });
      this.publish(s, '前台保护：已切回目标应用。');
    };
    let deadline = Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startTimer = () => {
      if (!s.options.minutes) return;
      const duration = s.options.minutes * 60000;
      deadline = Date.now() + duration;
      timer = setTimeout(() => active.controller.abort(), duration);
    };
    if (!s.options.exploratory) startTimer();
    const coverage = s.options.figmaLink ? new FigmaCoverage(this.folder(s.id)) : undefined;
    const sampled = new Map<string, number>();
    const coverageComplete = () => Boolean(s.figmaCoverage?.total && s.figmaCoverage.covered === s.figmaCoverage.total);
    const sampleCoverage = async (snapshot: UiSnapshot) => {
      if (!coverage || !active.captureAllowed) return false;
      const key = snapshotKey(snapshot);
      const previous = sampled.get(key);
      if (previous !== undefined && s.steps - previous < 20) return coverageComplete();
      sampled.set(key, s.steps);
      const texts = snapshot.nodes.flatMap(node => [node.text, node.description].filter(Boolean));
      const regions = snapshot.nodes.filter(node => node.clickable || node.text || node.description).map(node => node.box);
      try { s.figmaCoverage = await coverage.sample({ event: s.steps, texts, regions }, await this.capture(this.dataPath, s.deviceId)); }
      catch (error) { this.publish(s, `Figma 截图匹配未完成：${redact(String((error as Error).message || error), [figmaToken])}`); }
      return coverageComplete();
    };
    const runRule = async (index: number, snapshot: UiSnapshot): Promise<UiSnapshot> => {
      const rule = rules[index], stats = active.rules[index];
      active.controller.signal.throwIfAborted();
      stats.executed++; s.ruleExecutions++;
      const executionId = randomUUID(), startSequence = active.sequence + 1;
      const evidence = { ruleName: rule.name, executionId, startSequence };
      await this.trace(active, { type: 'rule', title: `规则开始：${rule.name}`, ...evidence, outcome: 'observed' }, rule.kind !== 'invariant');
      const checkRuleTarget = async () => {
        const status = await appStatus();
        if (status === 'exited') {
          await recordExit({ ruleName: rule.name });
          throw Object.assign(new Error('规则执行期间目标应用已退出。'), { name: 'AppExitError' });
        }
        if (status !== 'foreground') throw Object.assign(new Error('规则执行期间目标应用离开前台。'), { name: 'AppFocusError' });
      };
      try {
        for (const action of rule.actions) {
          active.controller.signal.throwIfAborted();
          if (action.type === 'wait') await delay(action.ms, undefined, { signal: active.controller.signal });
          else {
            await checkRuleTarget();
            if (action.type === 'swipe') await swipe(client!, action.direction);
            else {
              const id = await element(client!, action.label);
              if (!id) throw new Error(`找不到控件：${action.label}`);
              const route = `/element/${encodeURIComponent(id)}`;
              if (action.type === 'tap') await client!.session(`${route}/click`, 'POST', {});
              else {
                await client!.session(`${route}/clear`, 'POST', {});
                await client!.session(`${route}/value`, 'POST', { value: [...action.text] });
              }
            }
          }
          await this.trace(active, { type: 'rule', title: `${rule.name} · ${action.type}`, ...evidence, action, outcome: 'sent' }, true);
        }
        // Invariants and preconditions use one immutable snapshot. Only an
        // interacting property obtains a new hierarchy for its assertions.
        if (rule.actions.length) {
          await delay(s.options.throttleMs, undefined, { signal: active.controller.signal });
          await checkRuleTarget();
          snapshot = await readUi();
        }
        const failures = rule.expect.filter(check => snapshotContains(snapshot, check.label) !== check.present)
          .map(check => `${check.label}（预期${check.present ? '存在' : '不存在'}）`);
        if (failures.length) {
          s.ruleFailures++; stats.fails++;
          await this.trace(active, { type: 'rule', title: `规则失败：${rule.name}`, ...evidence, detail: failures.join('、'), outcome: 'failed' }, true);
          this.publish(s, `规则失败：${rule.name}`);
        } else { stats.passes++; await this.trace(active, { type: 'rule', title: `规则通过：${rule.name}`, ...evidence, outcome: 'passed' }); }
      } catch (error: any) {
        if (active.controller.signal.aborted) {
          stats.interrupted = (stats.interrupted || 0) + 1;
          await this.trace(active, { type: 'rule', title: `规则中断：${rule.name}`, ...evidence, detail: '取消发生在规则完成前，本次不计通过或失败。', outcome: 'interrupted' });
          throw error;
        }
        s.ruleErrors++; stats.errors++;
        await this.trace(active, { type: 'rule', title: `规则错误：${rule.name}`, ...evidence, detail: String(error.stack || error), outcome: 'error' }, true);
        if (error.name === 'TimeoutError' || error.name === 'AppExitError') throw error;
        // A failed property may already have changed the page. Never reuse
        // its stale pre-property hierarchy for the next exploration event.
        if (error.name === 'AppFocusError') await restoreForeground();
        else await checkRuleTarget();
        snapshot = await readUi();
      }
      return snapshot;
    };
    const checkRules = async (snapshot: UiSnapshot) => {
      const executed = new Set<string>();
      for (let chain = 0; chain <= 100; chain++) {
        if (guide && new LoginScreen(snapshot).isLoginPage()) return snapshot;
        const candidates = scheduler.candidates(rules, active.rules, snapshot);
        for (const [index, rule] of rules.entries()) if (rule.kind === 'invariant' && preconditionsSatisfied(rule, snapshot)) await runRule(index, snapshot);
        const key = snapshotKey(snapshot);
        const index = scheduler.choose(candidates.filter(index => !executed.has(`${index}:${key}`)));
        if (index === undefined) return snapshot;
        // Preserve Kea2's post-property observation without starving exploration
        // when an unconditional property leaves the hierarchy unchanged.
        if (chain === 100) { this.publish(s, '连续规则达到 100 次，恢复页面探索。'); return snapshot; }
        executed.add(`${index}:${key}`);
        active.graph.boundary();
        snapshot = await runRule(index, snapshot);
        await delay(s.options.throttleMs, undefined, { signal: active.controller.signal });
      }
      return snapshot;
    };
    const recover = async (reason: string) => {
      if ((s.recoveryCount || 0) >= (this.dependencies.maxRecoveries ?? 5)) throw new Error(`已达到恢复次数上限：${reason}。请检查应用状态或补充场景规则。`);
      s.recoveryCount = (s.recoveryCount || 0) + 1;
      await this.trace(active, { type: 'recovery', title: reason, outcome: 'recovered' }, true);
      this.publish(s, `${reason}；正在重启目标应用（${s.recoveryCount}/5）。`);
      await client!.session('/wda/apps/terminate', 'POST', { bundleId: s.packageName });
      await client!.session('/wda/apps/launch', 'POST', { bundleId: s.packageName });
      active.graph.recovered();
    };
    const recordExit = async (action?: unknown) => {
      s.crashCount++;
      await this.trace(active, { type: 'app-exit', title: '目标应用意外退出', action, detail: 'WDA 返回应用未运行；该记录不是已确认的系统崩溃诊断。', outcome: 'observed' }, true);
    };
    const ensureForeground = async () => {
      const status = await appStatus();
      if (status === 'foreground') return false;
      if (status === 'exited') {
        await recordExit();
        await recover('应用退出后的恢复');
        if (await appStatus() === 'foreground') return true;
      }
      await restoreForeground();
      return true;
    };
    const verifyCrud = async (snapshot: UiSnapshot) => {
      if (!crud) return;
      for (const step of crud.observe(snapshot)) {
        const title = `业务验证 · ${explorationCrudLabels[step]}已验证`;
        await this.trace(active, { type: 'observe', title, crudStep: step, detail: `测试记录标记：${crud.marker}`, outcome: 'passed' });
        (s.crudSteps ??= []).push(step);
        this.publish(s, title);
      }
    };
    const publishCrudIssue = () => {
      if (!crud?.reason || s.crudIssue) return;
      s.crudIssue = crud.reason;
      this.publish(s, `业务验证未完成：${crud.reason}。`);
    };
    const advanceLogin = async (snapshot: UiSnapshot) => {
      if (!guide) return false;
      if (guide.rearm(snapshot)) {
        delete s.loginResult;
        active.onPhase?.('login');
        this.publish(s, '检测到登录表单再次出现，正在重新自动登录…');
      }
      if (guide.done) return false;
      if (guide.phase === 'wait' && !active.captureAllowed) this.publish(s, '检测到登录页，正在自动填写账号和密码…');
      active.captureAllowed = false;
      try { await guide.advance(snapshot, client!); }
      catch (error) {
        if (!signal.aborted) s.loginResult = { status: 'failed', reason: redact(String((error as Error)?.message || error), loginSecrets(login)) };
        throw error;
      }
      if (guide.done && guide.status !== 'failed') {
        active.captureAllowed = true;
        if (s.status === 'running') active.onPhase?.('running');
      }
      if (guide.status === 'failed') throw new Error(`自动登录未完成：${guide.reason || ''}`);
      return true;
    };
    try {
      if (coverage && s.options.figmaLink) {
        this.publish(s, '正在读取 Figma 覆盖清单和画板…');
        await coverage.prepare(s.options.figmaLink, figmaToken, signal);
        s.figmaCoverage = coverage.progress();
      }
      client = await (this.dependencies.client?.(deviceWdaUrl(this.dataPath, s.deviceId), active.controller.signal) || new WdaClient(deviceWdaUrl(this.dataPath, s.deviceId), active.controller.signal)).connect(s.packageName);
      await ensureForeground();
      if (guide) {
        active.onPhase?.('login');
        while (!guide.done) {
          await advanceLogin(await readUi());
          if (guide.done) break;
          await delay(250, undefined, { signal });
          await ensureForeground();
        }
      }
      if (s.purpose !== 'security') finishTrace = startResponsivenessTrace(s.deviceId, s.packageName);
      if (s.options.exploratory) startTimer();
      s.status = 'running'; s.runningAt = new Date().toISOString();
      active.onPhase?.('running');
      if (s.options.monitorPerformance) s.performanceId = this.monitor.start({ id: s.deviceId, label: s.deviceLabel, state: 'device' }, s.packageName).id;
      this.publish(s, `开始状态图探索，随机种子 ${s.options.seed}。`);
      this.publish(s, s.options.takeScreenshots ? '逐步截图已开启，将在报告中保留每步操作截图。' : '逐步截图已关闭。');
      await this.trace(active, { type: 'observe', title: '测试初始页面', outcome: 'observed' }, true);
      if (guide && rules.length) await checkRules(await readUi());
      while (!active.controller.signal.aborted && Date.now() < deadline && (!s.options.maxEvents || s.steps < s.options.maxEvents)) {
        if (await ensureForeground()) crud?.abandon('应用切回前台，原业务操作上下文已变化');
        const snapshot = await readUi();
        if (await advanceLogin(snapshot)) {
          crud?.abandon('登录表单重新出现');
          await delay(s.options.throttleMs, undefined, { signal });
          continue;
        }
        await verifyCrud(snapshot);
        const before = active.graph.observe(snapshot);
        const previousStateCount = s.steps === 0 ? active.graph.stats().stateCount : s.stateCount || 0;
        if (await sampleCoverage(snapshot) && !crud?.guiding) { s.finishReason = '已覆盖全部 Figma 设计目标'; break; }
        if (active.graph.stats().graphLimited) { s.finishReason = '状态图达到数量上限'; break; }
        const guided = crud?.next(snapshot);
        if (guided === null) {
          await delay(Math.min(s.options.throttleMs, 500), undefined, { signal });
          continue;
        }
        publishCrudIssue();
        const decision = guided ? { action: guided, reason: '业务验证' } : active.graph.choose(before);
        if (guided) active.graph.boundary();
        if (s.options.takeScreenshots) await this.trace(active, { type: 'observe', phase: 'before', title: `操作前（计划）：${describeAction(decision.action)}`, state: before.id, action: decision.action, outcome: 'observed' }, true);
        if (await ensureForeground()) {
          crud?.abandon('应用切回前台，原业务操作上下文已变化');
          continue;
        }
        let actionRecorded = false;
        try {
          await executeExploreAction(client, decision.action);
          s.steps++;
          // Persist acknowledged actions before waits, so cancellation does not erase them.
          await this.trace(active, { type: 'explore', title: describeAction(decision.action), state: before.id, action: decision.action, detail: decision.reason, outcome: 'sent' });
          if (guided?.type === 'input' && await appStatus() === 'foreground') {
            try { await client.session('/wda/keyboard/dismiss', 'POST', {}); } catch { /* Keyboard may already be hidden. */ }
          }
          await delay(s.options.throttleMs, undefined, { signal: active.controller.signal });
          // Check after the last operation too: a max-events boundary must not
          // hide an exit caused by that operation or record SpringBoard as AUT.
          const appState = await appStatus();
          if (appState === 'exited') {
            if (!guided) active.graph.record(before, decision.action, undefined, true);
            actionRecorded = true;
            crud?.abandon('业务操作期间目标应用退出');
            await recordExit(decision.action); active.graph.boundary();
            if (!s.options.maxEvents || s.steps < s.options.maxEvents) await recover('应用退出后的恢复');
            continue;
          }
          if (appState === 'outside') {
            await this.trace(active, { type: 'explore', title: `${describeAction(decision.action)} · 应用离开前台`, state: before.id, action: decision.action, outcome: 'observed' });
            if (!guided) active.graph.record(before, decision.action, undefined, true);
            actionRecorded = true;
            crud?.abandon('业务操作期间目标应用离开前台');
            await restoreForeground();
            continue;
          }
          const resultSnapshot = await readUi();
          if (!active.captureAllowed) {
            crud?.abandon('登录表单重新出现');
            active.graph.boundary();
            continue;
          }
          const after = active.graph.observe(resultSnapshot);
          if (!guided) active.graph.record(before, decision.action, after);
          actionRecorded = true;
          const control = exploredControlKey(before.id, decision.action);
          if (control) active.controls.add(control);
          await this.trace(active, { type: 'explore', title: describeAction(decision.action), state: before.id, nextState: after.id, action: decision.action, detail: decision.reason, outcome: 'observed' }, true);
          await verifyCrud(resultSnapshot);
          if (crud?.pendingDeletion && s.options.maxEvents === s.steps) {
            await delay(50, undefined, { signal });
            if (await appStatus() === 'foreground') await verifyCrud(await readUi());
          }
          if (await sampleCoverage(resultSnapshot) && !crud?.guiding) { s.finishReason = '已覆盖全部 Figma 设计目标'; break; }
        } catch (error) {
          if (guided && !actionRecorded && !signal.aborted && !(error instanceof Error && error.name === 'TimeoutError')) {
            crud?.abandon('WDA 未能完成业务操作');
            await this.trace(active, { type: 'observe', title: '业务验证操作失败', detail: String(error), outcome: 'error' });
            continue;
          }
          if (!guided && !actionRecorded && !signal.aborted) active.graph.record(before, decision.action, undefined, true);
          throw error;
        }
        if (active.graph.stats().graphLimited) { s.finishReason = '状态图达到数量上限'; break; }
        if (rules.length && !guided && !crud?.guiding) {
          const ruleSnapshot = await checkRules(await readUi());
          if (!active.captureAllowed) continue;
          active.graph.observe(ruleSnapshot);
          if (await sampleCoverage(ruleSnapshot)) { s.finishReason = '已覆盖全部 Figma 设计目标'; break; }
        }
        if (s.options.exploratory) {
          s.eventsWithoutNewScreen = active.graph.stats().stateCount > previousStateCount ? 0 : (s.eventsWithoutNewScreen || 0) + 1;
          if (s.eventsWithoutNewScreen >= explorationStillEvents && !crud?.guiding) {
            if (!coverage && s.purpose !== 'loop') { s.finishReason = `连续 ${explorationStillEvents} 个事件未发现新界面`; break; }
            if (coverage && s.eventsWithoutNewScreen === explorationStillEvents) this.publish(s, `连续 ${explorationStillEvents} 个事件未发现新界面，继续探索 Figma 覆盖目标。`);
          }
        }
        Object.assign(s, active.graph.stats());
        if (s.steps % 10 === 0) this.checkpoint(active);
        this.publish(s, `事件 #${s.steps} · 页面状态 ${s.stateCount} · 转移 ${s.transitionCount} · ${decision.reason}`);
        if (s.graphLimited) { s.finishReason = '状态图达到数量上限'; break; }
        // Exploratory runs used to skip recovery entirely, so a picker loop would
        // spin until the timer expired. Recover on genuine stuck (same state kept
        // producing actions) while leaving CRUD guidance undisturbed.
        if (!crud?.guiding && ((active.graph.needsRecovery() && !s.options.exploratory) || (s.options.exploratory && active.graph.stuck()))) await recover('探索停滞或长期未发现新路径');
      }
      s.status = active.stopped ? 'stopped' : 'completed';
      s.finishReason ||= active.stopped ? '用户停止' : s.options.maxEvents && s.steps >= s.options.maxEvents ? '达到探索事件上限' : '达到测试时长';
    } catch (error: any) {
      if (active.stopped) { s.status = 'stopped'; s.finishReason = '用户停止'; }
      else if (active.controller.signal.aborted && Date.now() >= deadline && s.runningAt) { s.status = 'completed'; s.finishReason = '达到测试时长'; }
      else {
        const secrets = [figmaToken, ...loginSecrets(login)];
        s.status = 'failed'; s.error = redact(String(error?.message || error), secrets);
        if (error?.name === 'TimeoutError') s.anrCount++;
        await this.trace(active, { type: 'error', title: '引擎执行错误', detail: redact(String(error?.stack || error), secrets), outcome: 'error' }, true);
      }
    } finally {
      if (timer) clearTimeout(timer);
      const finishedAt = new Date().toISOString();
      const outcome = s.status;
      const diagnostics = s.purpose !== 'security' ? collectResponsiveness(s.deviceId, s.packageName, s.startedAt, finishedAt, finishTrace) : undefined;
      if (diagnostics) {
        s.status = 'stopping';
        this.publish(s, '正在汇总 iOS 系统无响应和动画卡顿数据…');
      }
      if (crud?.guiding) crud.abandon(`流程中断：${s.finishReason || s.error || '测试结束'}`);
      publishCrudIssue();
      if (s.performanceId) this.monitor.stop(s.performanceId);
      if (client) try { await client.destroy(); } catch (error: any) { this.publish(s, `会话清理：${error.message}`); }
      if (coverage) { s.figmaCoverage = coverage.progress(); if (s.figmaCoverage.total) coverage.persist(); }
      if (diagnostics) s.responsiveness = await diagnostics;
      s.finishedAt = finishedAt;
      s.status = outcome;
      active.graph.boundary();
      await this.trace(active, { type: 'observe', title: `测试结束：${s.status}`, outcome: 'observed' }, true);
      this.checkpoint(active); this.report(s); this.publish(s, `测试结束：${s.status}，报告已保存。`);
      if (this.current === active) this.current = undefined;
    }
  }
  private report(summary: StabilitySummary) {
    const directory = path.join(this.directory, summary.id);
    const graphFile = path.join(directory, 'graph.json'), ruleFile = path.join(directory, 'rules-statistics.json');
    const graph: GraphData = fs.existsSync(graphFile) ? JSON.parse(fs.readFileSync(graphFile, 'utf8')) : { seed: summary.options.seed || 0, states: [], transitions: [] };
    const rules: RuleStatistics[] = fs.existsSync(ruleFile) ? JSON.parse(fs.readFileSync(ruleFile, 'utf8')) : [];
    writeStabilityReport(directory, summary, graph, rules, summary.performanceId ? this.monitor.read(summary.performanceId) : undefined);
    summary.reportReady = true; summary.nativeReportReady = true; this.save(summary);
  }
}
