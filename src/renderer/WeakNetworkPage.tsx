import React, { useState } from 'react';
import { Check, Download, Loader2, MonitorSmartphone, Play, RefreshCw, Square } from 'lucide-react';
import { selectedDeviceIds } from '../shared/devices';
import {
  weakNetworkLabel, weakNetworkProfileLabel, weakNetworkProfiles, weakNetworkRestorationLabels, weakNetworkSetupLabels,
  type WeakNetworkProfileId
} from '../shared/weak-network';
import type { Device, Run, TestCase } from '../shared/types';
import { PackagePicker } from './PackagePicker';
import { RunProgressSummary, currentActivity } from './RunProgress';
import { useInstalledApplications } from './useInstalledApplications';
import './weak-network.css';

const api = window.api;
const runLabels = { running: '执行中', completed: '已完成', failed: '环境异常', cancelled: '已停止' };
const caseLabels = { pending: '等待中', running: '执行中', passed: '通过', failed: '失败', cancelled: '已停止', skipped: '未执行' };

type Props = {
  devices: Device[];
  preferredDevices: string[];
  devicesBusy: boolean;
  refreshDevices: () => Promise<void>;
  cases: TestCase[];
  defaultPackage: string;
  run?: Run;
  runnerBusy: boolean;
  onStart: (ids: number[], devices: string[], packageName: string, profile: WeakNetworkProfileId, address: string) => Promise<void>;
  onOpenDevices: () => void;
  notice: (message: string) => void;
};

export function WeakNetworkPage(props: Props) {
  const [choice, setChoice] = useState<string[]>();
  const [profile, setProfile] = useState<WeakNetworkProfileId>('constrained');
  const [address, setAddress] = useState('');
  const [packageName, setPackageName] = useState(props.defaultPackage);
  const [ids, setIds] = useState<number[]>([]);
  const [search, setSearch] = useState('');
  const [action, setAction] = useState<'start' | 'stop' | 'report'>();
  const [error, setError] = useState('');
  const online = props.devices.filter(device => device.state === 'device');
  const preferred = selectedDeviceIds(online, props.preferredDevices);
  const targets = selectedDeviceIds(online, choice ?? (preferred.length ? preferred : online.length === 1 ? [online[0].id] : []));
  const { applications, refresh: refreshApps } = useInstalledApplications(targets[0]);
  const active = props.run?.status === 'running';
  const busy = !!action || active;
  const matches = props.cases.filter(item => `${item.id} ${item.name}`.toLowerCase().includes(search.trim().toLowerCase()));
  const selected = props.cases.filter(item => ids.includes(item.id)).map(item => item.id);
  const all = matches.length > 0 && matches.every(item => ids.includes(item.id));

  async function perform(next: NonNullable<typeof action>, operation: () => Promise<void>) {
    setAction(next);
    setError('');
    try { await operation(); }
    catch (cause) {
      setError((cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, ''));
    } finally { setAction(undefined); }
  }

  return <>
    <div className="page-heading"><div><h1>弱网测试</h1><p>为指定服务应用弱网环境，再在所选模拟器上执行自动化用例。</p></div></div>
    <section className="config-card installation-device">
      <header><div><h2 id="weak-network-devices">可用 iOS Simulator</h2><p>已选 {targets.length} 台</p></div>
        <button className="button" disabled={busy || props.devicesBusy} onClick={() => {
          void props.refreshDevices().then(refreshApps);
        }}>
          {props.devicesBusy ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}刷新实例
        </button>
      </header>
      <fieldset className="installation-targets" aria-labelledby="weak-network-devices" disabled={busy}>
        {!online.length && <p className="device-empty">没有 WDA 已就绪的模拟器。 <button className="text-link" onClick={props.onOpenDevices}>前往模拟器配置</button></p>}
        {online.map(device => {
          const checked = targets.includes(device.id);
          return <label key={device.id} className={`installation-target ${checked ? 'selected' : ''}`}>
            <span className="device-icon"><MonitorSmartphone size={21}/></span>
            <span className="installation-target-name"><strong>{device.label}</strong><code>{device.id}</code></span>
            <input type="checkbox" checked={checked} aria-label={`${device.label} · ${device.id}`} onChange={event => {
              setChoice(event.target.checked ? [...targets, device.id] : targets.filter(id => id !== device.id));
            }}/>
            <span className="installation-check" aria-hidden="true">{checked && <Check size={15}/>}</span>
          </label>;
        })}
      </fieldset>
    </section>
    <section className="config-card weak-network-options">
      <header><div><h2>执行配置</h2><p>需要 macOS 非交互管理员授权。</p></div></header>
      <div className="weak-network-fields">
        <PackagePicker label="被测应用（Bundle ID）" fieldLabel="被测应用（Bundle ID）" value={packageName} onChange={setPackageName}
          disabled={busy} required clearable apps={applications?.items || []} loading={!!targets[0] && !applications}
          hint={applications?.error}/>
        <label className="field">弱网环境
          <select value={profile} disabled={busy} onChange={event => setProfile(event.target.value as WeakNetworkProfileId)}>
            {Object.entries(weakNetworkProfiles).map(([id, option]) => <option key={id} value={id}>{option.label}</option>)}
          </select>
          <small>{weakNetworkProfileLabel(profile)}</small>
        </label>
        <label className="field">被测服务 IP
          <input value={address} required disabled={busy} onChange={event => setAddress(event.target.value)} placeholder="IPv4 或 IPv6 地址"/>
        </label>
      </div>
      <p className="weak-network-note">限流作用于 macOS 宿主机往返此 IP 的流量，访问同一 IP 的其他应用和模拟器也会受影响。</p>
      <fieldset className="weak-network-cases" disabled={busy}>
        <legend>自动化用例 · 已选 {selected.length} 条</legend>
        <label className="field">搜索用例
          <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="用例编号或名称"/>
        </label>
        {matches.length ? <>
          <label className="checkbox-label"><input type="checkbox" checked={all} onChange={event => {
            const visible = matches.map(item => item.id);
            setIds(event.target.checked ? [...new Set([...ids, ...visible])] : ids.filter(id => !visible.includes(id)));
          }}/>选择全部可见用例</label>
          <div className="weak-network-case-list">{matches.map(item => <label className="checkbox-label" key={item.id}>
            <input type="checkbox" checked={ids.includes(item.id)} onChange={event => {
              setIds(event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id));
            }}/><span>#{item.id} · {item.name}</span>
          </label>)}</div>
        </> : <p className="weak-network-note">{props.cases.length ? '没有匹配的用例。' : '请先在「测试用例」中添加自动化用例。'}</p>}
      </fieldset>
      {error && <p className="error-banner" role="alert">{error}</p>}
      <footer>
        {active ? <button className="button danger-fill" disabled={!!action} onClick={() => void perform('stop', () => api.stopRun())}>
          {action === 'stop' ? <Loader2 size={15} className="spin"/> : <Square size={15}/>}停止并恢复网络
        </button> : <button className="button primary" disabled={busy || props.runnerBusy || !selected.length || !targets.length || !packageName.trim() || !address.trim()}
          onClick={() => void perform('start', () => props.onStart(selected, targets, packageName.trim(), profile, address.trim()))}>
          {action === 'start' ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}开始弱网测试
        </button>}
      </footer>
    </section>
    {props.run?.weakNetworkProfile && <WeakNetworkResult run={props.run} devices={props.devices} busy={!!action}
      onDownload={id => void perform('report', async () => {
        if (await api.exportWeakNetworkReport(id)) props.notice('弱网测试报告已保存。');
      })}
      onDetail={(runId, caseId, deviceId) => void perform('report', () => api.openReport(runId, caseId, deviceId))}/>}
  </>;
}

function WeakNetworkResult({ run, devices, busy, onDownload, onDetail }: {
  run: Run;
  devices: Device[];
  busy: boolean;
  onDownload: (runId: string) => void;
  onDetail: (runId: string, caseId: number, deviceId: string) => void;
}) {
  const evidence = run.weakNetworkEvidence;
  const label = (id: string) => devices.find(device => device.id === id)?.label || id;
  const setup = evidence ? weakNetworkSetupLabels[evidence.setup] : run.logs.some(line => line.includes('已核实弱网规则')) ? '规则已核验' : '未记录';
  const restoration = evidence ? weakNetworkRestorationLabels[evidence.restoration] : run.logs.some(line => line.includes('已核实本次弱网规则')) ? '已核实恢复' : '未记录';
  return <section className="config-card weak-network-report" aria-label="弱网测试报告">
    <header><div><h2>弱网测试报告</h2><p>{weakNetworkLabel(run.weakNetworkProfile!)}</p>
      <p>{[evidence?.packageName, new Date(run.startedAt).toLocaleString('zh-CN', { hour12: false })].filter(Boolean).join(' · ')}</p></div>
      <button className="button" disabled={run.status === 'running' || busy} onClick={() => onDownload(run.id)}><Download size={15}/>下载报告</button>
    </header>
    <RunProgressSummary run={run} status={runLabels[run.status]}/>
    {run.error && <p className="error-banner" role="alert">{run.error}</p>}
    <div className="weak-network-table">
      <table aria-label="实例网络核验"><thead><tr><th>实例</th><th>目标 IP</th><th>限流规则</th><th>恢复</th></tr></thead>
        <tbody>{run.deviceIds.map(id => <tr key={id}><td>{label(id)}<small>{id}</small></td><td>{evidence?.address || '—'}</td><td>{setup}</td><td>{restoration}</td></tr>)}</tbody>
      </table>
    </div>
    <div className="weak-network-table">
      <table aria-label="弱网用例结果"><thead><tr><th>用例</th><th>实例</th><th>结果</th><th>详情</th></tr></thead>
        <tbody>{run.results.map(result => <tr key={`${result.deviceId}:${result.id}`}>
          <td>#{result.id} · {result.name}</td><td>{label(result.deviceId)}</td><td>{caseLabels[result.status]}</td>
          <td>{result.status === 'running' ? currentActivity(result) : result.error}
            {result.report && run.status !== 'running' && <button className="text-link" disabled={busy} onClick={() => onDetail(run.id, result.id, result.deviceId)}>Midscene 报告</button>}
          </td>
        </tr>)}</tbody>
      </table>
    </div>
  </section>;
}
