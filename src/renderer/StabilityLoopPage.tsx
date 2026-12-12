import React, { useEffect, useState } from 'react';
import { Download, History, Play, Square } from 'lucide-react';
import { selectedDeviceIds } from '../shared/devices';
import { validOptionalExplorationLogin } from '../shared/exploration';
import { explorationMemory, loopNativeReportLabel, loopNativeReportReady, loopTiming, loopStatus, memoryTrend, type StabilityLoopEvidence, type StabilityLoopInput, type StabilityLoopRecord } from '../shared/stability-loop';
import type { RegressionRow } from '../shared/regression';
import type { Device, PerformanceSession } from '../shared/types';
import { PackagePicker } from './PackagePicker';
import { PerformanceChart } from './PerformancePage';
import { stabilityFormOptions, StabilityOptionsFields, useStabilityRules, validStabilityForm } from './StabilityOptionsFields';
import { useInstalledApplications } from './useInstalledApplications';
import { ResponsivenessMetrics } from './ResponsivenessMetrics';

const api = window.api;
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const isInteger = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

export function StabilityLoopPage({ devices, preferred, preferredPackage, otherRunning, notice }: {
  devices: Device[]; preferred: string[]; preferredPackage: string; otherRunning: boolean; notice: (text: string) => void;
}) {
  const [mode, setMode] = useState<StabilityLoopInput['mode']>('script');
  const [deviceChoice, setDevice] = useState('');
  const [packageName, setPackage] = useState(preferredPackage);
  const [scriptId, setScript] = useState('');
  const [rounds, setRounds] = useState(10);
  const [settle, setSettle] = useState(3);
  const [successText, setSuccessText] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [options, setOptions] = useState(() => ({ ...stabilityFormOptions(true), minutes: 30 }));
  const [scripts, setScripts] = useState<RegressionRow[]>([]);
  const [records, setRecords] = useState<StabilityLoopRecord[]>([]);
  const [selected, setSelected] = useState('');
  const [history, showHistory] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const online = devices.filter(device => device.state === 'device');
  const ready = selectedDeviceIds(online, preferred);
  const deviceId = online.some(device => device.id === deviceChoice) ? deviceChoice : ready.length === 1 ? ready[0] : online.length === 1 ? online[0].id : '';
  const { applications, refresh } = useInstalledApplications(deviceId);
  const current = records.find(record => record.status === 'running');
  const record = records.find(item => item.id === selected) ?? current ?? records[0];
  const disabled = pending || Boolean(current);
  const rules = useStabilityRules(packageName, mode === 'exploration' && !disabled, setOptions, setError, notice);
  const validPackage = Boolean(applications?.items.some(app => app.packageName === packageName));
  const validTiming = (!from && !to) || (isInteger(Number(from), 1, 4000) && isInteger(Number(to), Number(from), 4000));
  const readyScripts = scripts.filter(script => script.status === 'ready');
  const validMode = mode === 'script' ? readyScripts.some(script => script.id === scriptId) && isInteger(rounds, 1, 500) && isInteger(settle, 0, 300) && validTiming
    : validStabilityForm(options, false) && validOptionalExplorationLogin(options.login) && !rules.scriptBusy;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const update = async () => {
      try { const next = await api.stabilityLoopList(); if (active) setRecords(next); }
      catch (cause) { if (active) setError(errorText(cause)); }
      if (active) timer = setTimeout(update, 1000);
    };
    const unsubscribe = api.onRegression(state => setScripts(state.rows));
    void api.regressionState().then(state => { if (active) setScripts(state.rows); }).catch(cause => { if (active) setError(errorText(cause)); });
    void update();
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, []);

  async function action(work: () => Promise<void>) {
    setPending(true); setError('');
    try { await work(); } catch (cause) { setError(errorText(cause)); } finally { setPending(false); }
  }
  const exportNative = (id: string) => void action(() => api.stabilityLoopNativeReport(id));
  const start = () => action(async () => {
    const input: StabilityLoopInput = mode === 'script' ? { mode, deviceId, packageName, scriptId, rounds, settleSeconds: settle, successText,
      ...(from && to ? { timing: { from: Number(from), to: Number(to) } } : {}) }
      : { mode, deviceId, packageName, options: { minutes: options.minutes, throttleMs: options.throttleMs, maxEvents: options.maxEvents, figmaLink: options.figmaLink, login: options.login } };
    const result = await api.stabilityLoopStart(input);
    setRecords(records => [result, ...records.filter(item => item.id !== result.id)]);
    setSelected(result.id);
    setOptions(previous => ({ ...previous, login: undefined }));
  });

  return <div className="stability-page">
    <div className="page-heading"><div><h1>稳定性测试</h1><p>循环回放录制脚本或按时长运行 WDA 探索，记录应用的 CPU 和内存。</p></div>
      <button type="button" className="button" aria-expanded={history} onClick={() => { showHistory(!history); setSelected(''); }}><History size={15}/>{history ? '返回稳定性测试' : '历史记录'}</button>
    </div>
    {!history && <section className="config-card performance-controls stability-config">
      <header><h2>测试配置</h2></header>
      <fieldset disabled={disabled}>
        <div className="stability-options"><label className="field">运行方式<select aria-label="运行方式" value={mode} onChange={event => setMode(event.target.value as StabilityLoopInput['mode'])}><option value="script">录制脚本</option><option value="exploration">探索模式</option></select></label>
          <label className="field">模拟器<select aria-label="模拟器" value={deviceId} onChange={event => setDevice(event.target.value)}><option value="">请选择已连接 WDA 的模拟器</option>{online.map(device => <option value={device.id} key={device.id}>{device.label}</option>)}</select></label>
          <PackagePicker label="循环测试应用" value={packageName} onChange={name => { setPackage(name); if (name !== packageName) setOptions(previous => ({ ...previous, login: undefined })); }} apps={applications?.items || []} loading={Boolean(deviceId && !applications)}/></div>
        {mode === 'script' ? <>
          <label className="field">录制脚本<select value={scriptId} onChange={event => setScript(event.target.value)}><option value="">{readyScripts.length ? '请选择脚本' : '请先录制并同步脚本到 MinIO'}</option>{readyScripts.map(script => <option key={script.id} value={script.id}>{script.name}</option>)}</select></label>
          <div className="stability-options">
            <label className="field">循环轮数<input type="number" min={1} max={500} value={rounds} onChange={event => setRounds(event.target.valueAsNumber)}/></label>
            <label className="field">轮末采样等待（秒）<input type="number" min={0} max={300} value={settle} onChange={event => setSettle(event.target.valueAsNumber)}/></label>
            <label className="field">成功检查文字（可选）<input value={successText} maxLength={300} onChange={event => setSuccessText(event.target.value)} placeholder="如 上传成功"/></label>
          </div>
          <details className="loop-timing"><summary>步骤区间计时（可选）</summary><div className="stability-options">
            <label className="field">计时起始步骤<input type="number" min={1} max={4000} value={from} onChange={event => setFrom(event.target.value)}/></label>
            <label className="field">计时结束步骤<input type="number" min={1} max={4000} value={to} onChange={event => setTo(event.target.value)}/></label>
          </div><small>按全局顺序编号，包含等待步骤。测量恢复时间时，在脚本中录制中断和恢复动作，并填写轮末检查文字。</small></details>
        </> : <StabilityOptionsFields exploratory timed options={options} setOptions={setOptions} rules={rules}/>}
      </fieldset>
      {(error || applications?.error) && <p className="error-banner" role="alert">{error || applications?.error}</p>}
      <footer><button className="button" disabled={disabled || !deviceId} onClick={refresh}>刷新应用</button>
        {current ? <button className="button danger-fill" disabled={pending} onClick={() => void action(async () => { await api.stabilityLoopStop(current.id); setRecords(await api.stabilityLoopList()); })}><Square size={14}/>停止测试</button>
          : <button className="button primary" disabled={disabled || otherRunning || !validPackage || !validMode} onClick={() => void start()}><Play size={14}/>开始测试</button>}</footer>
    </section>}
    {history && <section className="config-card visual-history"><header><h2>历史记录</h2></header>
      {records.length ? <div className="visual-table"><table><thead><tr><th>开始时间</th><th>应用</th><th>运行方式</th><th>状态</th><th>操作</th></tr></thead><tbody>{records.map(item =>
        <tr key={item.id}><td>{new Date(item.startedAt).toLocaleString('zh-CN')}</td><td>{item.packageName}</td><td>{item.name}</td><td>{loopStatus[item.status]}</td><td><div className="button-group"><button className="button" aria-pressed={item.id === selected} onClick={() => setSelected(item.id)}>查看详情</button><button className="button" disabled={item.status === 'running' || pending} onClick={() => void action(() => api.stabilityLoopReport(item.id))}>下载稳定性报告</button>{loopNativeReportReady(item) && <button className="button" disabled={item.status === 'running' || pending} onClick={() => exportNative(item.id)}><Download size={14}/>下载{loopNativeReportLabel(item)}</button>}</div></td></tr>)}</tbody></table></div> : <p>暂无稳定性测试记录。</p>}
    </section>}
    {record && (!history || selected) && <section className="stability-log-card"><header><h2>{record.name} · {record.deviceLabel}</h2></header><LoopResult key={record.id} record={record} action={action}/></section>}
  </div>;
}

function LoopResult({ record, action }: { record: StabilityLoopRecord; action: (work: () => Promise<void>) => Promise<void> }) {
  const [performance, setPerformance] = useState<PerformanceSession>();
  const [evidence, setEvidence] = useState<StabilityLoopEvidence>();
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const read = async () => {
      try { const data = await api.stabilityLoopPerformance(record.id); if (active) setPerformance(data); }
      catch { /* Round results and the saved report are still available. */ }
      if (active && record.status === 'running') timer = setTimeout(read, 2000);
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [record.id, record.status]);
  const samples = performance?.samples || [];
  const timing = loopTiming(record.results);
  const memory = record.mode === 'script' ? memoryTrend(record.results) : explorationMemory(samples);
  return <>
    <p role="status">{loopStatus[record.status]} · {record.message}</p>
    {record.targetRounds && <p>通过 {record.results.filter(item => item.status === 'passed').length} / {record.targetRounds} 轮</p>}
    {record.exploration && <p>探索事件 {record.exploration.events} · 应用意外退出 {record.exploration.appExits} · WDA 超时 {record.exploration.timeouts} · 规则异常 {record.exploration.ruleFailures}</p>}
    <ResponsivenessMetrics data={record.responsiveness} running={record.status === 'running'}/>
    {record.performanceError && <p className="error-banner">{record.performanceError}</p>}
    {performance && <p>目标采样间隔 {performance.intervalMs / 1000} 秒 · {performance.sampleCount} 个样本{performance.sampleFailures ? ` · ${performance.sampleFailures} 次读取失败` : ''}</p>}
    <p>RSS 趋势 {memory}{timing.count ? ` · P95 ${timing.p95} ms（${timing.count} 个成功样本）` : ''}</p>
    {samples.length > 0 && <div className="visual-images"><PerformanceChart samples={samples} metric="cpuPercent" color="#7354d8" title="应用 CPU 占用"/><PerformanceChart samples={samples} metric="memoryPercent" color="#4e92af" title="应用内存占用"/></div>}
    {record.results.length > 0 && <div className="visual-table"><table><thead><tr><th>轮次</th><th>结果</th><th>耗时</th><th>RSS</th><th>详情</th></tr></thead><tbody>{record.results.map(round => <tr key={round.index}>
      <td>{round.index}</td><td>{{ passed: '通过', failed: '失败', cancelled: '已取消' }[round.status]}</td><td>{(round.elapsedMs / 1000).toFixed(1)} 秒</td><td>{round.rssMb === undefined ? '—' : `${round.rssMb.toFixed(1)} MB`}</td><td>{round.message}{round.sampleError && <div>{round.sampleError}</div>}
        {(round.evidence?.log || round.evidence?.screenshot) && <button className="text-link" onClick={() => void action(async () => setEvidence(await api.stabilityLoopEvidence(record.id, round.index)))}>查看证据</button>}</td>
    </tr>)}</tbody></table></div>}
    {evidence && <div className="stability-log-card">{evidence.screenshot && <div className="image-preview"><img src={evidence.screenshot} alt="故障截图"/></div>}{evidence.log && <pre className="stability-log">{evidence.log}</pre>}<button className="button" onClick={() => setEvidence(undefined)}>关闭证据</button></div>}
    {record.status !== 'running' && <div className="button-group"><button className="button" onClick={() => void action(() => api.stabilityLoopReport(record.id))}><Download size={14}/>下载稳定性报告</button>
      {loopNativeReportReady(record) && <button className="button" onClick={() => void action(() => api.stabilityLoopNativeReport(record.id))}><Download size={14}/>下载{loopNativeReportLabel(record)}</button>}
      {record.exploration && <button className="button" onClick={() => void action(() => api.stabilityReport(record.exploration!.id))}>查看探索明细</button>}</div>}
  </>;
}
