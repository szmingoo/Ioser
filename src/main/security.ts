import fs, { openAsBlob } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Device, SecurityApp, SecurityConfig, SecurityFinding, SecurityScan, SecurityScanDetail, SecuritySeverity, StabilitySummary, ZapScanInput } from '../shared/types';

const validId = (id: string) => typeof id === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
const counts = (): SecurityScan['counts'] => ({ high: 0, warning: 0, info: 0, secure: 0, unknown: 0 });
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
export { securityFindings, securitySeverityLabels } from './security-findings';
import { securityFindings, securitySeverityLabels, securityText as text } from './security-findings';
import { inspectSecurityApp, prepareSecurityApp, removeSecurityInput, securityScopeNotes } from './security-app';
import { parseZapReport } from './zap-report';
import { allowsCredentials, checkZapEndpoint, zapTarget } from './zap-dynamic';
import { validateZapConfig } from './zap-client';
import { atomicWrite } from './atomic-write';

export function validateSecurityConfig(input: SecurityConfig, requireKey = true): SecurityConfig {
  if (!input || typeof input.baseUrl !== 'string' || typeof input.apiKey !== 'string') throw new Error('MobSF 连接配置无效。');
  let url: URL;
  try { url = new URL(input.baseUrl.trim()); } catch { throw new Error('请填写完整的 MobSF 服务地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('MobSF 地址仅支持 HTTP/HTTPS，不能包含账号、查询参数或片段。');
  const apiKey = input.apiKey.trim();
  if ((requireKey && !apiKey) || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new Error('请填写有效的 MobSF API Key。');
  return { baseUrl: url.toString().replace(/\/+$/, ''), apiKey };
}

export class MobSFRequestError extends Error { constructor(message: string, readonly status?: number) { super(message); } }
type Active = { record: SecurityScan; controller: AbortController; done?: Promise<void>; timer?: ReturnType<typeof setInterval>; polling: boolean; seen: Set<string>; config: SecurityConfig; runtimeUpdateAt?: number };
type RuntimeStages = {
  resolveApp(signal: AbortSignal): Promise<string>;
  explore(signal: AbortSignal): Promise<StabilitySummary>;
};
type Options = { fetch?: typeof fetch; requestTimeout?: number; scanTimeout?: number; pollMs?: number; inspect?: typeof inspectSecurityApp; prepare?: typeof prepareSecurityApp };
export class SecurityScanner {
  private directory: string;
  private legacyZapDirectory: string;
  private records = new Map<string, SecurityScan>();
  private selected?: SecurityApp & { file: string };
  private current?: Active;
  private fetcher: typeof fetch;
  constructor(dataPath: string, private notify: (record: SecurityScanDetail) => void, private options: Options = {}) {
    this.directory = path.join(dataPath, 'security', 'scans'); fs.mkdirSync(this.directory, { recursive: true });
    this.legacyZapDirectory = path.join(dataPath, 'security', 'zap-scans');
    this.fetcher = options.fetch || fetch;
    for (const name of fs.readdirSync(this.directory)) {
      if (!validId(name)) continue;
      try {
        const record: SecurityScan = JSON.parse(fs.readFileSync(path.join(this.directory, name, 'session.json'), 'utf8'));
        if (record.id !== name) continue;
        if (record.status === 'running') {
          record.status = 'interrupted'; record.finishedAt = new Date().toISOString();
          record.error = record.zapTarget ? '程序退出，本次接口检查已中断。'
            : record.phase === 'exploring' ? '程序退出，本次运行检查已中断。' : '上次扫描等待因程序退出而中断，MobSF 服务端可能仍在分析。';
          record.phase = 'finished';
          if (record.runtime?.result && ['starting', 'running', 'stopping'].includes(record.runtime.result.status)) record.runtime.result.status = 'interrupted';
        }
        this.records.set(name, record); this.save(record); removeSecurityInput(path.join(this.directory, name));
      } catch { /* Preserve valid history even if a different record is damaged. */ }
    }
    this.loadLegacyZapHistory();
  }
  private loadLegacyZapHistory() {
    if (!fs.existsSync(this.legacyZapDirectory)) return;
    for (const id of fs.readdirSync(this.legacyZapDirectory)) {
      if (!validId(id) || this.records.has(id)) continue;
      const folder = path.join(this.legacyZapDirectory, id);
      try {
        const record: SecurityScan = JSON.parse(fs.readFileSync(path.join(folder, 'session.json'), 'utf8'));
        if (record.id !== id || record.engine !== 'zap' || typeof record.startedAt !== 'string') continue;
        if (record.status === 'running') {
          record.status = 'interrupted';
          record.phase = 'finished';
          record.error = '旧版扫描记录已归档。';
        }
        if (fs.existsSync(path.join(folder, 'proxy.json'))) {
          record.reportWarning = [record.reportWarning, '旧版会话留有系统代理恢复记录，请在 macOS 网络设置中核对代理。'].filter(Boolean).join('\n');
        }
        this.records.set(id, record);
      } catch { /* An unreadable legacy record must not hide other reports. */ }
    }
  }
  get active() { return Boolean(this.current); }
  get activeRuntimeDeviceId() { return this.current?.record.runtime?.deviceId; }
  state() {
    const selectedApp = this.selected ? { id: this.selected.id, name: this.selected.name, size: this.selected.size, bundleId: this.selected.bundleId, architectures: [...this.selected.architectures] } : undefined;
    return { activeId: this.current?.record.id, scans: [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(record => structuredClone(record)), selectedApp };
  }
  async select(file: string): Promise<SecurityApp> {
    if (this.current) throw new Error('扫描正在进行，请等待结束或取消等待。');
    const { file: appPath, ...selected } = await this.inspect(file);
    if (this.current) throw new Error('扫描正在进行，请等待结束或取消等待。');
    this.selected = { ...selected, file: appPath };
    return structuredClone(selected);
  }
  private async inspect(file: string, signal?: AbortSignal) {
    const { app, size } = await (this.options.inspect || inspectSecurityApp)(file, signal);
    return { id: randomUUID(), name: path.basename(app.path), size, bundleId: app.bundleId, architectures: app.architectures, file: app.path };
  }
  read(id: string): SecurityScanDetail {
    const record = this.record(id), folder = this.folder(id);
    const findings: SecurityFinding[] = fs.existsSync(path.join(folder, 'findings.json')) ? JSON.parse(fs.readFileSync(path.join(folder, 'findings.json'), 'utf8')) : [];
    const logs = fs.existsSync(path.join(folder, 'execution.log')) ? this.tail(path.join(folder, 'execution.log')) : [];
    return { ...structuredClone(record), findings, logs };
  }
  async importZapReport(file: string): Promise<SecurityScanDetail> {
    if (this.active) throw new Error('请等待 MobSF 扫描结束后导入 ZAP 报告。');
    if (!/\.json$/i.test(file)) throw new Error('请选择 ZAP 导出的 JSON 报告。');
    const maxSize = 20 * 1024 * 1024;
    const invalidSize = '请选择非空且不超过 20 MB 的 ZAP JSON 报告。';
    if (!(await fs.promises.stat(file)).isFile()) throw new Error(invalidSize);
    const input = await fs.promises.open(file, 'r');
    let bytes: Buffer;
    try {
      const stat = await input.stat();
      if (!stat.isFile() || stat.size < 1 || stat.size > maxSize) throw new Error(invalidSize);
      const buffer = Buffer.allocUnsafe(stat.size + 1);
      let length = 0;
      while (length < buffer.length) {
        const { bytesRead } = await input.read(buffer, length, buffer.length - length, null);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length !== stat.size) throw new Error('报告文件在读取时发生变化，请重新选择。');
      bytes = buffer.subarray(0, length);
    } finally { await input.close(); }

    let json: string;
    try { json = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { throw new Error('ZAP 报告必须使用 UTF-8 编码。'); }
    const { metadata, findings } = parseZapReport(json);
    if (this.active) throw new Error('请等待 MobSF 扫描结束后导入 ZAP 报告。');

    const now = new Date().toISOString();
    const record: SecurityScan = {
      id: randomUUID(), fileName: path.basename(file).slice(0, 200), size: bytes.length,
      startedAt: now, finishedAt: now, status: 'completed', phase: 'finished',
      serviceUrl: '', counts: { ...counts(), low: 0 }, findingCount: findings.length,
      reportReady: true, pdfReady: false, zapReport: metadata
    };
    for (const { severity } of findings) record.counts[severity] = (record.counts[severity] ?? 0) + 1;
    const folder = path.join(this.directory, record.id);
    fs.mkdirSync(folder, { mode: 0o700 });
    try {
      fs.writeFileSync(path.join(folder, 'findings.json'), JSON.stringify(findings));
      fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify({ source: 'zap', ...metadata, importedAt: now, findings }, null, 2));
      fs.writeFileSync(path.join(folder, 'report.html'), this.html(record, findings));
      this.save(record);
    } catch (error) {
      for (const name of ['findings.json', 'report.json', 'report.html', 'session.json.tmp']) {
        try { fs.unlinkSync(path.join(folder, name)); } catch { /* May not have been written. */ }
      }
      try { fs.rmdirSync(folder); } catch { /* Leave unfamiliar files untouched. */ }
      throw error;
    }
    this.records.set(record.id, record);
    return { ...structuredClone(record), findings, logs: [] };
  }
  async test(input: SecurityConfig) {
    const config = validateSecurityConfig(input);
    let reply;
    try { reply = await this.json(config, 'scans?page=1&page_size=1', undefined, undefined, 'GET'); }
    catch (error: any) { throw new Error(String(error.message).split(config.apiKey).join('***')); }
    if (!Array.isArray(reply.content) || typeof reply.count !== 'number') throw new Error('服务响应不是 MobSF 静态扫描 API，请检查服务地址。');
    return 'MobSF 连接成功，API Key 验证通过。';
  }
  start(appId: string, input: SecurityConfig) {
    if (!this.selected || this.selected.id !== appId) throw new Error('请重新选择要扫描的 Simulator .app。');
    const selected = this.selected;
    return this.startMobSF(input, selected, () => Promise.resolve(selected));
  }
  startCombined(input: SecurityConfig, device: Device, packageName: string, stages: RuntimeStages) {
    return this.startMobSF(input, { bundleId: packageName, name: packageName + '.app' }, async signal => {
      const selected = await this.inspect(await stages.resolveApp(signal), signal);
      if (selected.bundleId !== packageName) throw new Error('Simulator 返回的 .app 与所选 Bundle ID 不一致。');
      return selected;
    }, { device, explore: stages.explore });
  }
  updateRuntime(summary: StabilitySummary) {
    const active = this.current, runtime = active?.record.runtime;
    if (!active || !runtime || active.record.phase !== 'exploring' || summary.purpose !== 'security' ||
        summary.deviceId !== runtime.deviceId || summary.packageName !== active.record.packageName ||
        (runtime.result && summary.id !== runtime.result.id)) return;
    const { id, status, steps, stateCount, crashCount, anrCount, ruleFailures, ruleErrors, finishReason, figmaCoverage, reportReady, error } = summary;
    const changedState = status !== runtime.result?.status;
    runtime.result = { id, status, steps, crashCount, anrCount, ruleFailures, ruleErrors, reportReady,
      ...(stateCount !== undefined && { stateCount }), ...(finishReason && { finishReason }),
      ...(figmaCoverage && { figmaCoverage }), ...(error && { error: this.clean(active, error) }) };
    const now = Date.now();
    if (!changedState && now - (active.runtimeUpdateAt ?? 0) < 1000) return;
    active.runtimeUpdateAt = now;
    this.publish(active);
  }
  private startMobSF(input: SecurityConfig, source: Pick<SecurityApp, 'bundleId' | 'name'> & Partial<Pick<SecurityApp, 'size' | 'architectures'>>, select: (signal: AbortSignal) => Promise<SecurityApp & { file: string }>, runtimeStage?: { device: Device; explore: RuntimeStages['explore'] }) {
    if (this.current) throw new Error('已有安全扫描正在进行，请等待结束或取消等待。');
    const config = validateSecurityConfig(input);
    const runtime: SecurityScan['runtime'] = runtimeStage && { deviceId: runtimeStage.device.id, deviceLabel: runtimeStage.device.label };
    const record: SecurityScan = {
      id: randomUUID(), fileName: source.name, size: source.size ?? 0, packageName: source.bundleId,
      startedAt: new Date().toISOString(), status: 'running', phase: 'preparing', serviceUrl: config.baseUrl,
      counts: counts(), findingCount: 0, reportReady: false, pdfReady: false, inputKind: 'simulator-app',
      scopeNotes: [...securityScopeNotes], ...(source.architectures && { architectures: [...source.architectures] }),
      ...(runtime && { runtime })
    };
    fs.mkdirSync(path.join(this.directory, record.id)); this.records.set(record.id, record);
    const active: Active = { record, controller: new AbortController(), polling: false, seen: new Set(), config }; this.current = active;
    try { this.publish(active); } catch (error) { this.current = undefined; this.records.delete(record.id); throw error; }
    const signal = active.controller.signal;
    const cleanup = () => {
      try { removeSecurityInput(this.folder(record.id)); }
      catch { record.reportWarning = [record.reportWarning, '临时扫描文件未能清理，请检查数据目录。'].filter(Boolean).join('\n'); }
    };
    const run = async () => {
      try {
        const selected = await select(signal); signal.throwIfAborted();
        Object.assign(record, { fileName: selected.name, size: selected.size, architectures: [...selected.architectures] });
        await this.runStatic(active, selected);
      } catch (error) {
        signal.throwIfAborted();
        if (!runtime) throw error;
        record.staticError = this.clean(active, error instanceof Error ? error.message : String(error));
        this.log(active, 'MobSF 静态分析失败。' + record.staticError);
      } finally {
        clearInterval(active.timer);
        cleanup();
      }
      signal.throwIfAborted();
      if (runtime && runtimeStage) {
        record.phase = 'exploring';
        this.log(active, '正在运行 WDA Explorer，检查应用退出、超时及规则结果…');
        this.publish(active);
        try {
          const result = await runtimeStage.explore(signal);
          this.updateRuntime(result);
          signal.throwIfAborted();
          if (result.status !== 'completed') runtime.error = runtime.result?.error || '运行检查未完成。';
        } catch (error) {
          signal.throwIfAborted();
          runtime.error = this.clean(active, error instanceof Error ? error.message : String(error));
        }
        if (runtime.error) this.log(active, 'WDA 运行检查失败。' + runtime.error);
      }
      const outcomes = [!record.staticError, !runtime?.error];
      record.status = outcomes.every(Boolean) ? 'completed' : outcomes.some(Boolean) ? 'partial' : 'failed';
      if (record.status === 'completed') this.log(active, '安全扫描完成，结果和报告已保存在本机。');
      else if (record.status === 'partial') this.log(active, '部分阶段完成，已完成的结果和报告已保存在本机。');
    };
    active.done = run().catch(error => {
      record.status = signal.aborted ? 'cancelled' : 'failed';
      record.error = signal.aborted ? record.phase === 'exploring' ? '已停止运行检查，已生成的报告仍可查看。' : '已取消本机等待；MobSF 服务端可能继续分析。' : this.clean(active, error.message || String(error));
      this.log(active, record.error);
    }).finally(() => {
      active.controller.abort(); record.phase = 'finished'; record.finishedAt = new Date().toISOString();
      if (this.current === active) this.current = undefined;
      this.publish(active);
    });
    return this.read(record.id);
  }
  async cancel(id: string) { this.record(id); const active = this.current; if (active?.record.id === id) { active.controller.abort(); await active.done; } return this.read(id); }
  startZap(input: ZapScanInput, connection: SecurityConfig, device: Device) {
    if (this.current) throw new Error('已有安全扫描正在进行。');
    const target = zapTarget(input), config = validateZapConfig(connection);
    if (target.headers.length && !allowsCredentials(new URL(config.baseUrl))) throw new Error('传递鉴权 Header 时，ZAP 服务须使用 HTTPS 或本机回环地址。');
    const endpoint = target.url.origin + target.url.pathname;
    const record: SecurityScan = {
      id: randomUUID(), fileName: endpoint, size: 0, startedAt: new Date().toISOString(), status: 'running',
      phase: 'scanning', packageName: input.packageName, serviceUrl: config.baseUrl, counts: counts(),
      findingCount: 0, reportReady: false, pdfReady: false, zapTarget: { deviceId: device.id, deviceLabel: device.label, endpoint }
    };
    const folder = path.join(this.directory, record.id);
    fs.mkdirSync(folder);
    this.records.set(record.id, record);
    const active: Active = { record, controller: new AbortController(), polling: false, seen: new Set(), config };
    this.current = active;
    const signal = active.controller.signal;
    this.publish(active);
    active.done = checkZapEndpoint(config, target, signal, line => {
      this.log(active, line); this.publish(active);
    }, this.fetcher).then(findings => {
      signal.throwIfAborted();
      for (const item of findings) record.counts[item.severity] = (record.counts[item.severity] || 0) + 1;
      record.findingCount = findings.length;
      atomicWrite(path.join(folder, 'findings.json'), JSON.stringify(findings));
      atomicWrite(path.join(folder, 'report.json'), JSON.stringify({ source: 'zap', checks: ['HEAD', 'OPTIONS'], ...record.zapTarget, packageName: record.packageName, findings }, null, 2));
      atomicWrite(path.join(folder, 'report.html'), this.html(record, findings));
      record.reportReady = true;
      record.status = 'completed';
    }).catch(error => {
      record.status = signal.aborted ? 'cancelled' : 'failed';
      record.error = signal.aborted ? '已停止后续接口检查。' : this.clean(active, error.message || String(error));
      this.log(active, record.error);
    }).finally(() => {
      record.phase = 'finished'; record.finishedAt = new Date().toISOString();
      if (this.current === active) this.current = undefined;
      this.publish(active);
    });
    return this.read(record.id);
  }
  async close() { const active = this.current; active?.controller.abort(); await active?.done; }
  report(id: string, format: 'html' | 'json' | 'pdf') {
    const record = this.record(id);
    if (!['html', 'json', 'pdf'].includes(format) || !record.reportReady || format === 'pdf' && !record.pdfReady) throw new Error('报告尚未生成或此格式暂不可用。');
    const file = path.join(this.folder(id), `report.${format}`);
    if (!fs.existsSync(file)) throw new Error('本地报告文件不存在。');
    return file;
  }
  private async runStatic(active: Active, selected: SecurityApp & { file: string }) {
    const { record, config, controller } = active, signal = controller.signal, folder = this.folder(record.id);
    this.log(active, '正在准备 Simulator .app 文件…');
    const snapshot = await (this.options.prepare || prepareSecurityApp)(selected.file, folder, selected, signal); signal.throwIfAborted();
    const digest = createHash('md5'); for await (const chunk of fs.createReadStream(snapshot)) { signal.throwIfAborted(); digest.update(chunk); }
    record.hash = digest.digest('hex');
    record.phase = 'uploading'; this.log(active, '正在上传 Simulator .app 到配置的 MobSF 服务…'); this.publish(active);
    const form = new FormData(); form.set('file', await openAsBlob(snapshot, { type: 'application/octet-stream' }), 'simulator-app.ipa');
    const uploaded = await this.json(config, 'upload', form, signal, 'POST', 120000);
    if (uploaded.hash !== record.hash || uploaded.scan_type !== 'ipa') throw new Error('MobSF 返回的文件标识与所选 Simulator .app 不一致。');
    record.phase = 'scanning'; this.log(active, 'MobSF 正在分析 Simulator .app，进度以服务端日志为准…'); this.publish(active);
    // MobSF only updates an existing database row when re_scan=1. First scans must use 0.
    let existing = false;
    try { const old = await this.json(config, 'report_json', { hash: record.hash }, signal); existing = old.md5 === record.hash; }
    catch (error) { if (!(error instanceof MobSFRequestError && error.status === 404)) throw error; }
    active.timer = setInterval(() => void this.poll(active), this.options.pollMs || 2000);
    const scan = await this.json(config, 'scan', { hash: record.hash, re_scan: existing ? '1' : '0' }, signal, 'POST', this.options.scanTimeout || 20 * 60000);
    if ('task_id' in scan) await this.waitTask(active, scan.task_id);
    await this.poll(active); signal.throwIfAborted();
    record.phase = 'reporting'; this.log(active, '分析完成，正在保存报告…'); this.publish(active);
    const report = await this.json(config, 'report_json', { hash: record.hash }, signal, 'POST', 120000);
    if (report.md5 !== record.hash) throw new Error('报告与本次 Simulator .app 标识不一致。');
    if (report.bundle_id !== selected.bundleId) throw new Error('报告 Bundle ID 与所选 .app 不一致。');
    const findings = securityFindings(report);
    record.packageName = text(report.bundle_id); record.appName = text(report.app_name); record.versionName = text(report.app_version);
    record.findingCount = findings.length;
    for (const { severity } of findings) record.counts[severity] = (record.counts[severity] ?? 0) + 1;
    fs.writeFileSync(path.join(folder, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(folder, 'findings.json'), JSON.stringify(findings));
    fs.writeFileSync(path.join(folder, 'report.html'), this.html(record, findings));
    record.reportReady = true; this.publish(active);
    try {
      const pdf = await this.request(config, 'download_pdf', new URLSearchParams({ hash: record.hash }), signal, 'POST', 120000);
      const bytes = await this.bytes(pdf, 150 * 1024 ** 2);
      if (bytes.subarray(0, 5).toString() !== '%PDF-') throw new Error('MobSF 未返回有效的 PDF 文件。');
      fs.writeFileSync(path.join(folder, 'report.pdf'), bytes); record.pdfReady = true;
    } catch (error: any) { signal.throwIfAborted(); record.reportWarning = 'PDF 下载未完成，HTML 与 JSON 报告已保留：' + this.clean(active, error.message); this.log(active, record.reportWarning); }
  }
  private async waitTask(active: Active, taskId: string | null) {
    const deadline = Date.now() + (this.options.scanTimeout || 20 * 60000);
    while (Date.now() < deadline) {
      active.controller.signal.throwIfAborted();
      const tasks = await this.json(active.config, 'tasks', {}, active.controller.signal);
      const task = Array.isArray(tasks) && tasks.find(item => taskId ? item.task_id === taskId : item.checksum === active.record.hash);
      if (task?.completed_at) {
        if (/fail|timeout|error/i.test(task.status || '')) throw new Error(`MobSF 异步分析失败：${text(task.status)}`);
        return;
      }
      if (!task && !taskId) return;
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(new Error('已取消等待')); };
        const timer = setTimeout(() => { active.controller.signal.removeEventListener('abort', onAbort); resolve(); }, this.options.pollMs || 2000);
        active.controller.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    throw new Error('MobSF 分析等待超过 20 分钟，请查看服务状态后重试。');
  }
  private async poll(active: Active) {
    if (active.polling || active.controller.signal.aborted || this.current !== active) return;
    active.polling = true;
    try {
      const data = await this.json(active.config, 'scan_logs', { hash: active.record.hash! }, active.controller.signal, 'POST', 8000);
      if (this.current !== active || active.controller.signal.aborted || active.record.phase !== 'scanning') return;
      for (const entry of Array.isArray(data.logs) ? data.logs : []) {
        const line = typeof entry === 'string' ? entry : [entry.timestamp, entry.status, entry.exception].filter(Boolean).join(' · ');
        if (!line || active.seen.has(line)) continue;
        active.seen.add(line); this.log(active, line);
      }
      this.publish(active);
    } catch { /* A delayed log endpoint must not terminate the main scan request. */ }
    finally { active.polling = false; }
  }
  private async json(config: SecurityConfig, endpoint: string, values?: Record<string, string> | FormData, signal?: AbortSignal, method = 'POST', timeout?: number): Promise<any> {
    const body = values instanceof FormData ? values : values ? new URLSearchParams(values) : undefined;
    const response = await this.request(config, endpoint, body, signal, method, timeout);
    const raw = (await this.bytes(response, 100 * 1024 ** 2)).toString('utf8');
    let result; try { result = JSON.parse(raw); } catch { throw new Error('MobSF 返回了非 JSON 响应，请检查服务地址。'); }
    if (result?.error) throw new MobSFRequestError(text(result.error));
    return result;
  }
  private async bytes(response: Response, limit: number) {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('MobSF 返回了空响应。');
    const chunks: Uint8Array[] = []; let length = 0;
    try {
      while (true) {
        const { value, done } = await reader.read(); if (done) break;
        length += value.length;
        if (length > limit) { await reader.cancel(); throw new Error(`MobSF 响应超过 ${limit / 1024 ** 2} MB，无法载入。`); }
        chunks.push(value);
      }
      return Buffer.concat(chunks, length);
    } catch (error: any) {
      if (['AbortError', 'TimeoutError'].includes(error.name)) throw new Error('MobSF 响应读取超时或已取消，请检查服务状态。');
      throw error;
    } finally { reader.releaseLock(); }
  }
  private async request(config: SecurityConfig, endpoint: string, body?: BodyInit, signal?: AbortSignal, method = 'POST', timeout = this.options.requestTimeout || 15000) {
    try {
      const response = await this.fetcher(`${config.baseUrl}/api/v1/${endpoint}`, { method, body, redirect: 'error', headers: { Authorization: config.apiKey }, signal: AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]) });
      if (!response.ok) {
        const message = response.status === 401 || response.status === 403 ? 'MobSF API Key 验证失败，请检查连接配置。' : `MobSF 请求失败（HTTP ${response.status}）。`;
        await response.body?.cancel(); throw new MobSFRequestError(message, response.status);
      }
      return response;
    } catch (error: any) {
      if (error instanceof MobSFRequestError) throw error;
      if (signal?.aborted) throw error;
      throw new Error(error.name === 'TimeoutError' ? 'MobSF 请求超时，请检查服务状态。' : '无法连接 MobSF，请确认服务已启动、地址可访问。');
    }
  }
  private record(id: string) { const record = this.records.get(id); if (!validId(id) || !record) throw new Error('安全扫描记录不存在。'); return record; }
  private folder(id: string) { return path.join(this.record(id).engine === 'zap' ? this.legacyZapDirectory : this.directory, id); }
  private tail(file: string) {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size, start = Math.max(0, size - 256 * 1024), bytes = Buffer.alloc(size - start);
      fs.readSync(fd, bytes, 0, bytes.length, start);
      return bytes.toString('utf8').split('\n').slice(start ? 1 : 0).filter(Boolean).slice(-300);
    } finally { fs.closeSync(fd); }
  }
  private clean(active: Active, value: string) { return String(value).split(active.config.apiKey).join('***').slice(0, 6000); }
  private log(active: Active, line: string) { fs.appendFileSync(path.join(this.folder(active.record.id), 'execution.log'), this.clean(active, line).replace(/\x1b\[[0-9;]*m/g, '') + '\n'); }
  private save(record: SecurityScan) { atomicWrite(path.join(this.directory, record.id, 'session.json'), JSON.stringify(record)); }
  private publish(active: Active) { this.save(active.record); this.notify(this.read(active.record.id)); }
  private html(record: SecurityScan, findings: SecurityFinding[]) {
    if (record.zapReport || record.zapTarget) {
      const title = record.zapReport ? 'ZAP 导入报告' : 'ZAP 接口检查报告';
      const label = (severity: SecuritySeverity) => severity === 'warning' ? '中风险' : securitySeverityLabels[severity];
      const totals = Object.entries(record.counts).filter(([level]) => level !== 'secure').map(([level, count]) => `${label(level as SecuritySeverity)} ${count}`).join(' · ');
      const rows = findings.map(item => `<article><h2>${escape(label(item.severity))} · ${escape(item.title)}</h2><pre>${escape(item.description)}</pre><pre>${escape(item.evidence.join('\n'))}</pre><pre>${escape(item.references.join('\n'))}</pre></article>`).join('');
      const scope = record.zapTarget ? `${record.packageName} · ${record.zapTarget.deviceLabel} · HEAD / OPTIONS` : `${record.zapReport!.siteCount} 个站点`;
      const generated = record.zapReport?.generatedAt;
      return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${title}</title><style>body{font:14px/1.8 -apple-system,sans-serif;max-width:1080px;margin:40px auto;padding:20px;color:#44384d}h1{color:#7354d8}article{border:1px solid #e9e0f2;padding:18px;margin:15px 0;border-radius:8px}pre{white-space:pre-wrap;overflow-wrap:anywhere}h2{font-size:16px}</style><h1>${title}</h1><p>${escape(record.fileName)} · ${escape(scope)}</p>${generated ? `<p>原报告生成时间：${escape(generated)}</p>` : ''}<p>${totals}</p>${rows || '<p>这份 ZAP 报告没有告警。</p>'}</html>`;
    }
    const rows = findings.map(item => `<article><h3>${escape(securitySeverityLabels[item.severity])} · ${escape(item.title)}</h3><p>${escape(item.category)}</p><pre>${escape(item.description)}</pre><pre>${escape(item.evidence.join('\n'))}</pre><pre>${escape(item.references.join('\n'))}</pre></article>`).join('');
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Simulator .app 安全扫描报告</title><style>body{font:14px/1.8 'Microsoft YaHei',sans-serif;max-width:1080px;margin:40px auto;padding:20px;color:#44384d}h1{color:#7354d8}article{border:1px solid #e9e0f2;padding:18px;margin:15px 0;border-radius:8px}pre{white-space:pre-wrap;overflow-wrap:anywhere}h3{margin:0}p{color:#80698e}</style><h1>Simulator .app 安全扫描报告</h1><p>${escape(record.fileName)} · ${escape(record.packageName)} · ${escape(record.versionName)}</p><p>分析归档 MD5：${escape(record.hash)} · 开始时间：${escape(record.startedAt)}</p><p>以下为 MobSF 静态分析发现项。敏感权限、特征匹配与疑似密钥需结合业务确认；完整原始结果保存在 JSON 和 MobSF PDF 报告中。</p><p>${Object.entries(record.counts).map(([key, count]) => `${securitySeverityLabels[key as SecuritySeverity]} ${count}`).join(' · ')}</p>${(record.scopeNotes || []).map(note => `<p>${escape(note)}</p>`).join('')}${rows || '<p>本次没有归类到发现项，请结合完整报告核对扫描范围。</p>'}</html>`;
  }
}
