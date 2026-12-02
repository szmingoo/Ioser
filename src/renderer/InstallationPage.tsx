import React, { useEffect, useState } from 'react';
import { Check, Download, Loader2, MonitorSmartphone, RefreshCw, Trash2, Upload } from 'lucide-react';
import { selectedDeviceIds } from '../shared/devices';
import type { Device, SimulatorApp, PackageOperationResult } from '../shared/types';

const api = window.api;
type Props = {
  devices: Device[];
  preferredDevices: string[];
  devicesBusy: boolean;
  refreshDevices: () => Promise<void>;
  onInstalled: (bundleId: string) => Promise<void>;
  openSimulators: () => void;
  notice: (message: string, error?: boolean) => void;
};
type PackageLists = { selection: string; packages: Map<string, string[]>; errors: PackageOperationResult[] };
type Batch = { title: string; rows: (PackageOperationResult & { label: string })[] };
const errorMessage = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function InstallationPage({ devices, preferredDevices, devicesBusy, refreshDevices, onInstalled, openSimulators, notice }: Props) {
  const [choice, setChoice] = useState<string[]>();
  const [selectedApp, setSelectedApp] = useState<SimulatorApp>();
  const [packageName, setPackageName] = useState('');
  const [lists, setLists] = useState<PackageLists>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<'file' | 'install' | 'uninstall'>();
  const [error, setError] = useState('');
  const [batch, setBatch] = useState<Batch>();
  const online = devices.filter(device => device.simulatorState === 'Booted');
  const preferred = online.filter(device => preferredDevices.includes(device.id)).map(device => device.id);
  const selected = choice ?? (preferred.length ? preferred : online.length === 1 ? [online[0].id] : []);
  const targets = online.filter(device => selected.includes(device.id)).map(device => device.id);
  const selection = JSON.stringify([...targets].sort());
  const applications = lists?.selection === selection ? lists : undefined;
  const installedOn = applications?.packages.get(packageName) || [];
  const label = (id: string) => online.find(device => device.id === id)?.label || id;

  useEffect(() => {
    let cancelled = false;
    const ids: string[] = JSON.parse(selection);
    setLists(undefined);
    void Promise.allSettled(ids.map(id => api.uninstallableApplications(id))).then(replies => {
      if (cancelled) return;
      const packages = new Map<string, string[]>(), errors: PackageOperationResult[] = [];
      replies.forEach((reply, i) => {
        if (reply.status === 'rejected') { errors.push({ deviceId: ids[i], error: errorMessage(reply.reason) }); return; }
        for (const { packageName } of reply.value) {
          const devices = packages.get(packageName) || [];
          devices.push(ids[i]); packages.set(packageName, devices);
        }
      });
      setLists({ selection, packages, errors });
      setPackageName(previous => packages.has(previous) ? previous : '');
    });
    return () => { cancelled = true; };
  }, [selection, revision]);

  async function perform(action: NonNullable<typeof busy>, run: () => Promise<void>) {
    setBusy(action); setError('');
    try { await run(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setBusy(undefined); }
  }
  function finish(action: string, target: string, results: PackageOperationResult[]) {
    const passed = results.filter(item => !item.error).length;
    setBatch({ title: action + ' · ' + target, rows: results.map(row => ({ ...row, label: label(row.deviceId) })) });
    setRevision(previous => previous + 1);
    notice(`${action}完成，${passed}/${results.length} 台成功。`, passed !== results.length);
  }
  async function install() {
    if (!selectedApp) return;
    const { app, results } = await api.installAppMany(targets, selectedApp.path);
    finish('安装升级', app.name, results);
    if (results.some(result => !result.error)) {
      try { await onInstalled(app.bundleId); }
      catch (cause) { setError(`安装结果已保留，被测应用设置保存失败。 ${errorMessage(cause)}`); }
    }
  }
  async function uninstall() {
    const results = await api.uninstallApplications(installedOn, packageName);
    if (results) finish('卸载', packageName, results);
  }

  return <>
    <div className="page-heading"><div><h1>安装升级</h1><p>在所选 iOS Simulator 上安装、覆盖更新或卸载应用。</p></div></div>
    <section className="config-card installation-device">
      <header><div><h2 id="installation-devices">已启动的 iOS Simulator</h2><p>已选 {targets.length} 台</p></div>
        <button className="button" disabled={!!busy || devicesBusy} onClick={() => void refreshDevices().then(() => setRevision(previous => previous + 1))}>
          {devicesBusy ? <Loader2 size={15} className="spin"/> : <RefreshCw size={15}/>}刷新实例
        </button></header>
      <fieldset className="installation-targets" aria-labelledby="installation-devices" disabled={!!busy}>
        {!online.length && <p className="device-empty">没有已启动的模拟器。 <button className="text-link" onClick={openSimulators}>前往模拟器配置</button></p>}
        {online.map(device => {
          const checked = targets.includes(device.id);
          return <label key={device.id} className={`installation-target ${checked ? 'selected' : ''}`}>
            <span className="device-icon"><MonitorSmartphone size={21}/></span>
            <span className="installation-target-name"><strong>{device.label}</strong><code>{device.id}</code></span>
            <input type="checkbox" checked={checked} aria-label={`${device.label} · ${device.id}`} onChange={event => {
              setChoice(event.target.checked ? [...targets, device.id] : targets.filter(id => id !== device.id)); setError('');
            }}/>
            <span className="installation-check" aria-hidden="true">{checked && <Check size={15}/>}</span>
          </label>;
        })}
      </fieldset>
    </section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="database-grid installation-actions">
      <section className="config-card">
        <header><span className="stat-icon purple"><Download size={20}/></span><div><h2>安装或升级</h2><p>应用已安装时，直接覆盖安装并保留本地数据。</p></div></header>
        <div className="installation-app"><div><strong>{selectedApp?.name || '尚未选择 .app'}</strong>{selectedApp && <small>{selectedApp.bundleId} · {selectedApp.version} · {selectedApp.architectures.join(' / ')} · 最低 iOS {selectedApp.minimumOS || '未声明'}</small>}</div>
          <button className="button" disabled={!!busy} onClick={() => void perform('file', async () => { const selected = await api.importApp(); if (selected) setSelectedApp(selected); })}><Upload size={15}/>导入 .app</button>
        </div>
        <footer><button className="button primary" disabled={!!busy || !targets.length || !selectedApp} onClick={() => void perform('install', install)}>{busy === 'install' ? <Loader2 size={15} className="spin"/> : <Download size={15}/>}安装升级</button></footer>
      </section>
      <section className="config-card">
        <header><span className="stat-icon blue"><Trash2 size={20}/></span><div><h2>卸载应用</h2><p>应用和本地数据将从所选实例删除。</p></div></header>
        <label className="field">已安装应用
          <select aria-label="要卸载的应用" value={installedOn.length ? packageName : ''} disabled={!!busy || !applications?.packages.size} onChange={event => { setPackageName(event.target.value); setError(''); }}>
            <option value="">{!targets.length ? '请先选择实例' : !applications ? '正在读取应用…' : applications.errors.length === targets.length ? '应用列表读取失败' : !applications.packages.size ? '没有可卸载应用' : '选择 Bundle ID'}</option>
            {[...(applications?.packages.keys() || [])].sort().map(name => <option key={name} value={name}>{name}{targets.length > 1 && `（${applications!.packages.get(name)!.length}/${targets.length} 台）`}</option>)}
          </select>
        </label>
        {applications?.errors.map(row => <p key={row.deviceId} className="error-banner" role="alert">{label(row.deviceId)} · {row.error}</p>)}
        <footer>
          <button className="button" disabled={!!busy || !targets.length} onClick={() => setRevision(previous => previous + 1)}><RefreshCw size={15}/>刷新应用</button>
          <button className="button" disabled={!!busy || !installedOn.length} onClick={() => void perform('uninstall', uninstall)}>{busy === 'uninstall' ? <Loader2 size={15} className="spin"/> : <Trash2 size={15}/>}卸载应用</button>
        </footer>
      </section>
    </div>
    {batch && <section className="config-card installation-results" aria-label="操作结果"><h2>{batch.title}</h2><ul>{batch.rows.map(row => <li key={row.deviceId}><span>{row.label} · {row.deviceId}</span><span className={row.error ? 'error-text' : 'success-text'}>{row.error || '成功'}</span></li>)}</ul></section>}
  </>;
}
