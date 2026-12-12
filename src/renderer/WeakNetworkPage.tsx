import React, { useState } from 'react';
import { weakNetworkLabel, weakNetworkProfiles, type WeakNetworkProfileId } from '../shared/weak-network';
import type { Device, Run, TestCase } from '../shared/types';

type Props = {
  devices: Device[];
  cases: TestCase[];
  packageName: string;
  busy: boolean;
  runs: Run[];
  start: (ids: number[], devices: string[], profile: WeakNetworkProfileId, address: string) => void;
  openReport: (id: string) => void;
};

export function WeakNetworkPage({ devices, cases, packageName, busy, runs, start, openReport }: Props) {
  const [profile, setProfile] = useState<WeakNetworkProfileId>('constrained');
  const [confirmed, setConfirmed] = useState(false);
  const [address, setAddress] = useState('');
  const [deviceIds, setDeviceIds] = useState<string[]>([]);
  const [caseIds, setCaseIds] = useState<number[]>([]);
  const available = devices.filter(device => device.state === 'device');
  const selectedDevices = available.filter(device => deviceIds.includes(device.id)).map(device => device.id);
  const selectedCases = cases.filter(item => caseIds.includes(item.id)).map(item => item.id);

  return <>
    <div className="page-heading"><div><h1>弱网测试</h1><p>在指定弱网条件下执行现有用例，并在测试报告中记录配置。</p></div></div>
    <section className="config-card">
      <label className="field">弱网配置
        <select value={profile} disabled={busy} onChange={event => { setProfile(event.target.value as WeakNetworkProfileId); setConfirmed(false); }}>
          {Object.keys(weakNetworkProfiles).map(key => <option key={key} value={key}>{weakNetworkLabel(key as WeakNetworkProfileId)}</option>)}
        </select>
      </label>
      <label className="field">被测服务 IP
        <input value={address} disabled={busy} onChange={event => { setAddress(event.target.value); setConfirmed(false); }} placeholder="IPv4 或 IPv6 地址"/>
      </label>
      <p>需要 macOS 的非交互管理员授权。限流覆盖宿主机往返该 IP 的流量，包括其他应用和模拟器访问同一地址的连接。</p>
      <fieldset className="installation-targets" disabled={busy}>
        <legend>已连接模拟器</legend>
        {!available.length && <p>没有已连接的模拟器。</p>}
        {available.map(device => <label key={device.id}><input type="checkbox" checked={deviceIds.includes(device.id)} onChange={event => {
          setDeviceIds(event.target.checked ? [...deviceIds, device.id] : deviceIds.filter(id => id !== device.id));
        }}/>{device.label}</label>)}
      </fieldset>
      <fieldset className="installation-targets" disabled={busy}>
        <legend>测试用例</legend>
        {!cases.length && <p>暂无用例。</p>}
        {cases.map(item => <label key={item.id}><input type="checkbox" checked={caseIds.includes(item.id)} onChange={event => {
          setCaseIds(event.target.checked ? [...caseIds, item.id] : caseIds.filter(id => id !== item.id));
        }}/>{item.name}</label>)}
      </fieldset>
      <p>被测应用 {packageName || '尚未配置，请先安装并选择应用'}</p>
      <label><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)}/>确认对该 IP 自动应用弱网配置</label>
      <footer><button className="button primary" disabled={busy || !confirmed || !address.trim() || !selectedDevices.length || !selectedCases.length || !packageName} onClick={() => {
        setConfirmed(false);
        start(selectedCases, selectedDevices, profile, address.trim());
      }}>执行弱网测试</button></footer>
    </section>
    {runs.some(run => run.weakNetworkProfile) && <section className="config-card installation-results"><h2>弱网测试记录</h2><ul>
      {runs.filter(run => run.weakNetworkProfile).map(run => <li key={run.id}>
        <span>{new Date(run.startedAt).toLocaleString()} · {weakNetworkLabel(run.weakNetworkProfile!)}</span>
        <button className="button" disabled={run.status === 'running'} onClick={() => openReport(run.id)}>查看报告</button>
      </li>)}
    </ul></section>}
  </>;
}
