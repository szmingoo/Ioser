import React, { useEffect, useRef, useState } from 'react';
import { Activity, FileText, FolderOpen, Loader2, Play, RefreshCw, ShieldCheck, Square } from 'lucide-react';
import type { Device, InstalledApplication, StabilityOptions, StabilitySession, StabilityState, StabilitySummary } from '../shared/types';
import { formatExplorationCrud, validOptionalExplorationLogin } from '../shared/exploration';
import { PerformanceChart } from './PerformancePage';
import { PackagePicker } from './PackagePicker';
import { StabilityOptionsFields, stabilityFormOptions, useStabilityRules, validStabilityForm } from './StabilityOptionsFields';
import { hasResponsivenessFindings } from '../shared/responsiveness';
import { ResponsivenessMetrics } from './ResponsivenessMetrics';

const api = window.api;
const labels: Record<StabilitySummary['status'], string> = { starting: '准备中', running: '测试中', stopping: '停止中', completed: '已完成', stopped: '已停止', failed: '执行失败', interrupted: '已中断' };
const isLive = (item?: StabilitySummary) => !!item && ['starting', 'running', 'stopping'].includes(item.status);
const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
const elapsed = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;
const errorText = (error: any) => String(error?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const upsert = (items: StabilitySummary[], item: StabilitySummary) => [item, ...items.filter(old => old.id !== item.id)].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
function savedForm(key: string): { deviceId: string; packageName: string; options: StabilityOptions } | undefined {
  try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return value && typeof value.deviceId === 'string' && typeof value.packageName === 'string' && value.options ? value : undefined; } catch { return; }
}
function mergeSession(previous: StabilitySession | undefined, next: StabilitySession): StabilitySession {
  if (!previous || previous.id !== next.id) return next;
  const latest = !isLive(previous) && isLive(next) || previous.steps > next.steps ? previous : next;
  return { ...latest, logs: latest.logs, performance: next.performance && (!previous.performance || next.performance.sampleCount >= previous.performance.sampleCount) ? next.performance : previous.performance };
}

export function StabilityPage({ devices, devicesBusy, refreshDevices, preferredPackage, notice, exploratory = false, otherRunning = false }: { devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>; preferredPackage: string; notice: (text: string, error?: boolean) => void; exploratory?: boolean; otherRunning?: boolean }) {
  const formKey = exploratory ? 'exploration-form' : 'stability-form';
  const testName = exploratory ? '探索性测试' : '稳定性测试';
  const draft = useRef(savedForm(formKey));
  const [deviceId, setDeviceId] = useState(draft.current?.deviceId || '');
  const [packageName, setPackageName] = useState(draft.current?.packageName || preferredPackage);
  const [loadedApps, setLoadedApps] = useState<{ deviceId: string; revision: number; items: InstalledApplication[] }>();
  const [appsBusy, setAppsBusy] = useState(false);
  const [appsRefresh, setAppsRefresh] = useState(0);
  const [options, setOptions] = useState(() => stabilityFormOptions(exploratory, draft.current?.options));
  const [formReady, setFormReady] = useState(false);
  const packageEdited = useRef(false);
  const [engine, setEngine] = useState<StabilityState['engine']>();
  const [sessions, setSessions] = useState<StabilitySummary[]>([]);
  const [session, setSession] = useState<StabilitySession>();
  const [activeId, setActiveId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [appsError, setAppsError] = useState('');
  const [now, setNow] = useState(Date.now());
  const [autoScroll, setAutoScroll] = useState(true);
  const selected = useRef('');
  const alive = useRef(true);
  const logsRef = useRef<HTMLPreElement>(null);
  const online = devices.filter(device => device.state === 'device');
  const running = Boolean(activeId);
  const rules = useStabilityRules(packageName, formReady && !running, setOptions, setError, notice);
  const deviceReady = online.some(device => device.id === deviceId);
  const applications = loadedApps?.deviceId === deviceId && loadedApps.revision === appsRefresh ? loadedApps.items : [];

  async function open(id: string, restoreConfig = false) {
    selected.current = id; setLoading(true);
    try {
      const record = await api.stabilityRead(id);
      if (!alive.current || selected.current !== id) return;
      setSession(previous => mergeSession(previous, record));
      if (isLive(record) || restoreConfig) { setDeviceId(record.deviceId); setPackageName(record.packageName); setOptions(stabilityFormOptions(exploratory, record.options)); }
    } catch (cause) { if (alive.current) setError(errorText(cause)); }
    finally { if (alive.current && selected.current === id) setLoading(false); }
  }
  useEffect(() => {
    alive.current = true;
    let receivedUpdate = false;
    const unsubscribe = api.onStability(update => {
      if (update.session.purpose || Boolean(update.session.options.exploratory) !== exploratory) return;
      receivedUpdate = true;
      setSessions(items => upsert(items, update.session));
      setActiveId(previous => isLive(update.session) ? update.session.id : previous === update.session.id ? '' : previous);
      if (isLive(update.session) && !selected.current) selected.current = update.session.id;
      if (selected.current !== update.session.id) return;
      setSession(previous => {
        const same = previous?.id === update.session.id;
        const samples = same ? previous.performance?.samples || [] : [];
        const performance = update.performance ? { ...update.performance, samples: update.sample && !samples.some(point => point.at === update.sample!.at) ? [...samples, update.sample] : samples } : same ? previous.performance : undefined;
        return { ...update.session, logs: [...(same ? previous.logs : []), ...(update.logs || [])].slice(-400), performance };
      });
    });
    void api.stabilityState().then(async state => {
      if (!alive.current) return;
      const records = state.sessions.filter(item => !item.purpose && Boolean(item.options.exploratory) === exploratory);
      const active = records.find(item => item.id === state.activeId);
      setEngine(state.engine); setSessions(items => items.reduce((all, item) => upsert(all, item), records));
      if (!receivedUpdate) setActiveId(active?.id || '');
      const id = active?.id || records[0]?.id;
      if (id) await open(id, !!active || !draft.current); else setLoading(false);
      if (alive.current) setFormReady(true);
    }).catch(cause => { if (alive.current) { setLoading(false); setFormReady(true); setError(errorText(cause)); } });
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => { alive.current = false; unsubscribe(); clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (formReady && !devicesBusy && !running && !deviceReady && online.length) setDeviceId(online[0].id);
  }, [devices, deviceReady, running, devicesBusy, formReady]);
  useEffect(() => {
    let cancelled = false;
    setAppsError('');
    setAppsBusy(deviceReady);
    if (!deviceReady) return;
    void api.applications(deviceId).then(items => { if (!cancelled) setLoadedApps({ deviceId, revision: appsRefresh, items }); }).catch(cause => { if (!cancelled) setAppsError(errorText(cause)); }).finally(() => { if (!cancelled) setAppsBusy(false); });
    return () => { cancelled = true; };
  }, [deviceId, appsRefresh, deviceReady]);
  useEffect(() => {
    if (!formReady || running || packageEdited.current || !deviceReady || applications.some(app => app.packageName === packageName)) return;
    const recent = sessions.find(item => item.deviceId === deviceId && applications.some(app => app.packageName === item.packageName));
    const restored = [preferredPackage, recent?.packageName].find(name => applications.some(app => app.packageName === name));
    if (restored) setPackageName(restored);
  }, [applications, deviceId, deviceReady, formReady, packageName, preferredPackage, running, sessions]);
  useEffect(() => {
    if (formReady) {
      const { script, login, ...configuration } = options;
      localStorage.setItem(formKey, JSON.stringify({ deviceId, packageName, options: configuration }));
    }
  }, [formReady, deviceId, packageName, options]);
  useEffect(() => { if (autoScroll && logsRef.current) logsRef.current.scrollTop = logsRef.current.scrollHeight; }, [session?.logs, autoScroll]);

  async function attempt(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (cause) { setError(errorText(cause)); }
    finally { if (alive.current) setBusy(false); }
  }
  const start = () => attempt(async () => {
    const record = await api.stabilityStart(deviceId, packageName, exploratory ? { ...options, exploratory, exerciseCrud: true } : { ...options, exploratory });
    if (!alive.current) return;
    setOptions(previous => ({ ...previous, login: undefined }));
    selected.current = record.id; setActiveId(record.id); setSession(previous => mergeSession(previous, record));
    setSessions(items => upsert(items, record)); notice(testName + '已启动');
  });
  const stop = () => attempt(async () => {
    const record = await api.stabilityStop(activeId);
    if (!alive.current) return;
    setActiveId(''); setSession(previous => mergeSession(previous, record));
    setSessions(items => upsert(items, record)); notice('测试已停止，已有结果已保存');
  });
  const durationMs = session ? Math.max(0, (session.finishedAt ? Date.parse(session.finishedAt) : now) - Date.parse(session.runningAt || session.startedAt)) : 0;
  const progress = session ? Math.min(isLive(session) ? 99 : 100, 100 * Math.max(
    session.options.minutes ? durationMs / (session.options.minutes * 60000) : 0,
    session.options.maxEvents ? session.steps / session.options.maxEvents : 0,
    session.figmaCoverage?.total ? session.figmaCoverage.covered / session.figmaCoverage.total : 0
  )) : 0;
  const findings = session && (session.crashCount + session.anrCount + session.ruleFailures + session.ruleErrors > 0 || [1, 2, 3].includes(session.exitCode ?? 0) || hasResponsivenessFindings(session.responsiveness));
  const startHint = otherRunning ? '请等待另一项测试结束' : !deviceId || !online.some(device => device.id === deviceId) ? '请选择已连接的测试设备' : appsBusy ? '正在读取设备中的应用…' : !packageName ? '请选择或输入要测试的 Bundle ID' : !applications.some(item => item.packageName === packageName) ? '当前设备未找到此应用，请刷新应用列表或重新选择' : exploratory && !validOptionalExplorationLogin(options.login) ? '启用自动登录时，请同时填写账号和密码' : '';
  return <div className="stability-page">
    <div className="page-heading"><div><div className="eyebrow">应用专项测试</div><h1>{testName}</h1><p>{exploratory ? '发现应用页面与操作路径，支持按事件数、时长或 Figma 覆盖目标结束。' : '自动探索应用页面，记录意外退出、WDA 超时及规则检查结果。'}</p></div><span className="stability-engine"><ShieldCheck size={15}/>WDA Explorer {engine?.version || '1.0'}</span></div>
    <section className="config-card performance-controls stability-config">
      <header><h2>测试配置</h2><span className={`performance-status ${running ? 'is-running' : ''}`}>{running ? labels[session?.status || 'starting'] : '就绪'}</span></header>
      {engine?.error && <div className="error-banner" role="alert">{engine.error}</div>}
      <fieldset disabled={running || busy || loading || rules.scriptBusy}>
        <div className="performance-fields">
          <label className="field">测试设备<select aria-label={`${testName}设备`} value={deviceId} onChange={event => { packageEdited.current = false; setDeviceId(event.target.value); }}><option value="">请选择已连接设备</option>{online.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}{deviceId && !deviceReady && <option value={deviceId}>{deviceId} · 未连接</option>}</select></label>
          <PackagePicker label={`${testName}应用`} apps={applications} loading={appsBusy} value={packageName} onChange={name => { packageEdited.current = true; setPackageName(name); }} disabled={running || busy}/>
        </div>
        <StabilityOptionsFields exploratory={exploratory} options={options} setOptions={setOptions} rules={rules}/>
        <label className="field">随机种子（可选）<input aria-label="探索随机种子" type="number" min={0} max={4294967295} placeholder="留空则自动生成并记录" value={options.seed ?? ''} onChange={event => setOptions(previous => ({ ...previous, seed: event.target.value === '' ? undefined : Number(event.target.value) }))}/><small>固定种子用于复核策略选择，实际路径仍会受应用数据和网络影响。</small></label>
        {!exploratory && <label className="check-label stability-performance-check"><input type="checkbox" checked={options.monitorPerformance} onChange={event => setOptions(previous => ({ ...previous, monitorPerformance: event.target.checked }))}/>测试时采集 CPU 和内存，结束后保留曲线</label>}
        <label className="check-label stability-performance-check"><input type="checkbox" aria-label="逐步截图" checked={options.takeScreenshots ?? false} onChange={event => setOptions(previous => ({ ...previous, takeScreenshots: event.target.checked }))}/>开启逐步截图（成功操作也保留）</label>
        <p className="stability-script-hint">记录每个探索事件和规则操作的界面截图，在 Ioser 报告中查看。开启后会增加存储占用和执行耗时。</p>
      </fieldset>
      {appsError && <div className="error-banner" role="alert">{appsError}</div>}
      {!running && !loading && startHint && <p className="stability-start-hint" role="status">{startHint}</p>}
      <footer><div className="button-group"><button className="button" disabled={running || busy || devicesBusy} onClick={() => void refreshDevices()}><RefreshCw size={14} className={devicesBusy ? 'spin' : ''}/>刷新设备</button><button className="button" disabled={running || busy || appsBusy || !deviceId} onClick={() => setAppsRefresh(count => count + 1)}>刷新应用</button></div>{running ? <button className="button danger-fill" disabled={busy || session?.status === 'stopping'} onClick={() => void stop()}>{busy || session?.status === 'stopping' ? <Loader2 size={14} className="spin"/> : <Square size={14} fill="currentColor"/>}{session?.status === 'stopping' ? '停止并保存中…' : '停止测试'}</button> : <button className="button primary" disabled={otherRunning || busy || loading || appsBusy || rules.scriptBusy || !engine?.ready || !online.some(device => device.id === deviceId) || !applications.some(item => item.packageName === packageName) || !validStabilityForm(options, exploratory) || exploratory && !validOptionalExplorationLogin(options.login)} onClick={() => void start()}>{busy ? <Loader2 size={14} className="spin"/> : <Play size={14} fill="currentColor"/>}开始测试</button>}</footer>
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="performance-history"><label htmlFor="stability-record">测试记录</label><select id="stability-record" aria-label="稳定性测试记录" disabled={running || loading || busy || !sessions.length} value={session?.id || ''} onChange={event => void open(event.target.value)}>{!sessions.length && <option value="">暂无测试记录</option>}{sessions.map(item => <option key={item.id} value={item.id}>{time(item.startedAt)} · {item.packageName} · {item.deviceId} · {labels[item.status]}</option>)}</select>{loading && <Loader2 size={15} className="spin"/>}</div>
    {session ? <>
      <div className="stability-result-heading"><div><strong>{session.packageName}</strong><p>{session.deviceLabel} · {session.deviceId} · {time(session.startedAt)}</p></div><span className={`stability-result ${findings || session.status === 'failed' ? 'has-issues' : ''}`}>{isLive(session) ? labels[session.status] : session.status === 'completed' ? findings ? '发现异常' : '本次未发现异常' : labels[session.status]}</span></div>
      <p className="performance-caption">页面状态 {session.stateCount || 0} · 状态转移 {session.transitionCount || 0} · 恢复 {session.recoveryCount || 0} 次 · 随机种子 {session.options.seed ?? '—'}{session.finishReason ? ` · ${session.finishReason}` : ''}</p>
      {session.figmaCoverage && <p className="performance-caption">Figma 已覆盖 {session.figmaCoverage.covered}/{session.figmaCoverage.total} · 未覆盖 {session.figmaCoverage.pending} · 待确认 {session.figmaCoverage.review} · 设计图不可用 {session.figmaCoverage.unavailable}</p>}
      {session.options.exerciseCrud && <p className="stability-start-hint">{formatExplorationCrud(session.crudSteps)}{session.crudIssue && ` · ${session.crudIssue}`}</p>}
      {session.error && <div className="error-banner" role="alert">{session.error}</div>}
      {!!session.screenshotErrors && <div className="error-banner" role="alert">本次有 {session.screenshotErrors} 次截图失败，具体步骤请查看报告。</div>}
      {session.performanceError && <div className="error-banner" role="alert">性能采集已停止：{session.performanceError}。稳定性测试仍按自身状态执行。</div>}
      <div className="performance-metrics stability-metrics"><div><span>探索用时</span><strong>{elapsed(durationMs)}</strong><small>{session.status === 'starting' ? '正在准备引擎及设备' : `计划 ${session.options.minutes} 分钟 · ${labels[session.status]}`}</small></div><div><span>已发送探索事件</span><strong>{session.steps}</strong><small>上限 {session.options.maxEvents || '不限'}</small></div><div><span>意外退出 / WDA 超时</span><strong>{session.crashCount}<em> / </em>{session.anrCount}</strong><small>以本次引擎记录为准</small></div><div><span>规则失败 / 错误</span><strong>{session.ruleFailures}<em> / </em>{session.ruleErrors}</strong><small>{session.options.script ? `规则执行 ${session.ruleExecutions} 次` : '本次未配置业务规则'}</small></div></div>
      {isLive(session) && <div className="progress-track"><div style={{ width: `${progress}%` }}/></div>}
      <section className="stability-log-card"><header><h2>实时日志</h2><label className="check-label"><input type="checkbox" checked={autoScroll} onChange={event => setAutoScroll(event.target.checked)}/>自动跟随</label><div className="button-group"><button className="button" disabled={!session.reportReady || busy} onClick={() => void attempt(() => api.stabilityReport(session.id))}><FileText size={14}/>查看报告</button><button className="button" disabled={!session.nativeReportReady || busy} onClick={() => void attempt(() => api.stabilityReport(session.id, true))}>WDA Explorer 报告</button><button className="button" disabled={busy} onClick={() => void attempt(() => api.stabilityFolder(session.id))}><FolderOpen size={14}/>结果目录</button></div></header><pre ref={logsRef} aria-label="稳定性实时日志" className="stability-log">{session.logs.length ? session.logs.join('\n') : '正在等待引擎输出…'}</pre><p>界面显示最近 400 行，完整日志保存在结果目录。未触发的业务规则不计为通过。</p></section>
      <ResponsivenessMetrics data={session.responsiveness} running={isLive(session)}/>
      {session.performance && <><div className="stability-chart-title"><Activity size={17}/><h2>测试期间性能</h2><span>{session.performance.sampleCount} 个采样点 · CPU 峰值 {session.performance.peakCpuPercent?.toFixed(2) ?? '—'}% · RSS 峰值 {session.performance.peakMemoryPssMb?.toFixed(1) ?? '—'} MB</span></div><div className="performance-charts"><PerformanceChart samples={session.performance.samples} metric="cpuPercent" title="CPU 占用率" color="#7957d7"/><PerformanceChart samples={session.performance.samples} metric="memoryPercent" title="内存占用率" color="#398b9b"/></div></>}
    </> : !loading && <div className="performance-empty"><ShieldCheck size={35}/><h2>开始一次稳定性测试</h2><p>选择设备和应用，设置测试时长，探索过程与报告将保存在本机。</p></div>}
  </div>;
}
