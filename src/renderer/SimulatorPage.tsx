import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, FileText, Layers3, Loader2, MonitorSmartphone, Play, Power, RefreshCw, X } from 'lucide-react';
import { DeviceLogs } from './DeviceLogs';
import { selectedDeviceIds } from '../shared/devices';
import type { Device, Settings, InstalledApplication } from '../shared/types';
import { PackagePicker } from './PackagePicker';

// 从第一台已选中的在线实例读取已安装应用（支持下拉查询 + 手输模糊匹配）。
function useInstalledApps(devices: Device[], selected: string[]) {
  const [state, setState] = React.useState<{ key: string; apps: InstalledApplication[]; loading: boolean }>({ key: '', apps: [], loading: false });
  const deviceId = devices.find(device => device.state === 'device' && selected.includes(device.id))?.id ?? '';
  useEffect(() => {
    if (!deviceId) { setState({ key: '', apps: [], loading: false }); return; }
    let cancelled = false;
    setState(previous => ({ ...previous, key: deviceId, loading: true }));
    void api.applications(deviceId).then(apps => {
      if (!cancelled) setState({ key: deviceId, apps, loading: false });
    }).catch(() => {
      if (!cancelled) setState({ key: deviceId, apps: [], loading: false });
    });
    return () => { cancelled = true; };
  }, [deviceId]);
  return { apps: state.key === deviceId ? state.apps : [], loading: Boolean(deviceId) && state.key !== deviceId, hasDevice: Boolean(deviceId) };
}
const api = window.api;

type Props = { devices: Device[]; selected: string[]; setSelected: React.Dispatch<React.SetStateAction<string[]>>; busy: boolean; refresh: () => Promise<void>; onDevices: (devices: Device[]) => void; settings: Settings; saveSettings: (settings: Settings) => Promise<void>; notice: (text: string, error?: boolean) => void; onImage: (image: { title: string; src: string }) => void; openInstallation: () => void };
const errorText = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '');
const deviceStatus = ['已连接', '待启动 WDA', '未启动'];
const devicePriority = (device: Device) => device.state === 'device' ? 0 : device.simulatorState === 'Booted' ? 1 : 2;
export function SimulatorPage({ devices, selected, setSelected, busy, refresh, onDevices, settings, saveSettings, notice, onImage, openInstallation }: Props) {
  const [task, setTask] = useState('');
  const [draft, setDraft] = useState(settings);
  const [logs, setLogs] = useState<Device>();
  const settingsApps = useInstalledApps(devices, selected);
  const awaitingSelection = useRef(new Set<string>());
  const dialogRef = useRef<HTMLDialogElement>(null);
  const orderedDevices = [...devices].sort((a, b) => devicePriority(a) - devicePriority(b));
  useEffect(() => { if (logs) dialogRef.current?.showModal(); }, [logs]);
  useEffect(() => {
    const ready = devices.filter(device => awaitingSelection.current.has(device.id) && device.state === 'device');
    for (const device of devices) {
      if (device.state === 'device' || device.wdaStartup === 'failed' || device.simulatorState === 'Shutdown') awaitingSelection.current.delete(device.id);
    }
    if (ready.length) setSelected(previous => selectedDeviceIds(devices, [...previous, ...ready.map(device => device.id)]));
  }, [devices, setSelected]);
  async function action(key: string, work: () => Promise<void>) {
    setTask(key); try { await work(); } catch (e) { notice(errorText(e), true); } finally { setTask(''); }
  }
  function start(device: Device, boot: boolean) {
    void action(device.id, async () => {
      try {
        const found = await (boot ? window.api.bootSimulator(device.id) : window.api.startWda(device.id));
        awaitingSelection.current.add(device.id);
        onDevices(found);
        notice(boot ? '模拟器已开机' : 'WDA 已连接，模拟器已选中');
      } catch (error) {
        await refresh();
        throw error;
      }
    });
  }
  return <>
    <div className="page-heading"><div><div className="eyebrow">IOS SIMULATOR CONNECTIONS</div><h1>模拟器配置</h1><p>连接本机 Xcode iOS Simulator，多设备并发执行测试。</p></div><div className="button-group"><button className="button" onClick={openInstallation}><Download size={16}/>前往安装升级</button><button className="button primary" disabled={busy || !!task} onClick={() => void refresh()}><RefreshCw size={16} className={busy ? 'spin' : ''}/>检测模拟器</button></div></div>
    <div className="info-banner"><MonitorSmartphone size={20}/><div><strong>Xcode iOS Simulator</strong><p>模拟器开机后会自动启动 WDA，首次编译约需 1–4 分钟。每台设备使用独立端口，支持的机型和 iOS 版本以当前 Xcode 已安装的 Runtime 为准。</p></div><span className="tag">仅模拟器 · .app</span></div>
    <section className="devices-section"><div className="section-heading"><h2>可用模拟器 <span className="count-pill">{devices.length}</span></h2><span>{selected.length} 台已选中 · 每台执行完整的所选用例</span></div>
      <div className="device-grid">{orderedDevices.map(device => {
        const booted = device.simulatorState === 'Booted';
        const starting = task === device.id || device.simulatorState === 'Booting' || device.wdaStartup === 'starting';
        const screenshotTask = `screen-${device.id}`;
        const shutdownTask = `shutdown-${device.id}`;
        const shuttingDown = task === shutdownTask || device.simulatorState === 'Shutting Down';
        return <article key={device.id} className={`device-card ${selected.includes(device.id) ? 'selected' : ''}`}>
          <div className="device-card-top"><span className="device-icon"><MonitorSmartphone size={29}/></span><input type="checkbox" aria-label={`选择实例 ${device.id}`} disabled={device.state !== 'device'} checked={selected.includes(device.id)} onChange={e => setSelected(previous => e.target.checked ? [...previous, device.id] : previous.filter(id => id !== device.id))}/></div>
          <h3>{device.label}</h3><code>{device.id}</code>{device.wdaUrl && <small className="simulator-endpoint">{device.wdaUrl}</small>}
          <div className="device-card-bottom">
            <span className={`device-state ${device.state === 'device' ? 'online' : ''}`}><span/>{shuttingDown ? '正在关机…' : starting ? booted ? '正在启动 WDA…' : '正在启动模拟器…' : device.wdaStartup === 'failed' ? 'WDA 启动失败' : deviceStatus[devicePriority(device)]}</span>
            {!booted && <button className="text-link" disabled={!!task || starting || shuttingDown} onClick={() => start(device, true)}>{starting ? <Loader2 size={14} className="spin"/> : <Play size={14}/>}启动模拟器</button>}
            {booted && <div className="device-card-actions">
              {device.wdaStartup === 'failed' && !starting && <button className="text-link" disabled={!!task} onClick={() => start(device, false)}><Play size={14}/>重试 WDA</button>}
              <button className="text-link" disabled={!!task || shuttingDown} onClick={() => void action(shutdownTask, async () => { try { onDevices(await window.api.shutdownSimulator(device.id)); notice('模拟器已关机'); } catch (error) { await refresh(); throw error; } })}>{task === shutdownTask ? <Loader2 size={14} className="spin"/> : <Power size={14}/>}关闭模拟器</button>
            </div>}
          </div>
          {device.wdaStartup === 'failed' && device.wdaError && <details className="wda-failure"><summary>查看 WDA 失败原因</summary><p>{device.wdaError}</p></details>}
          <div className="device-card-actions device-card-tools" role="group" aria-label="实例诊断">
            <button className="text-link" disabled={!booted || !!task} onClick={() => void action(screenshotTask, async () => onImage({ title: `实时截图 · ${device.label}`, src: await window.api.screenshot(device.id) }))}>{task === screenshotTask ? <Loader2 size={14} className="spin"/> : <MonitorSmartphone size={14}/>}查看截图</button>
            <button className="text-link" disabled={!booted} onClick={() => setLogs(device)}><FileText size={14}/>查看运行日志</button>
          </div>
        </article>;
      })}</div>
      {!devices.length && <div className="device-empty"><MonitorSmartphone size={35}/><h3>{busy ? '正在检测 Simulator…' : '尚未找到可用 iOS Simulator'}</h3><p>请在 Mac 上安装完整 Xcode，在 Settings → Components 下载 iOS Runtime，<br/>并在 Devices and Simulators 中创建模拟器后重新检测。</p></div>}
      {(task || devices.some(device => device.wdaStartup)) && <p className="stability-start-hint" role="status">WDA 编译和启动日志位于数据目录的 wda 文件夹。</p>}
    </section>
    <section className="config-card execution-config"><header><span className="stat-icon purple"><Layers3 size={21}/></span><div><h2>执行设置</h2><p>多模拟器并行，同一模拟器内按用例顺序执行。</p></div></header><div className="execution-fields">
      <label className="field">最大并发实例数<input type="number" min={1} max={16} aria-label="最大并发实例数" value={draft.maxConcurrency} onChange={e => setDraft({ ...draft, maxConcurrency: Number(e.target.value) })}/><small>范围 1–16，请根据 Mac 和模型服务性能调整。</small></label>
      <label className="field">单条用例超时（秒）<input type="number" min={30} max={3600} value={draft.caseTimeout} onChange={e => setDraft({ ...draft, caseTimeout: Number(e.target.value) })}/></label>
      <div className="field"><PackagePicker label="Bundle ID（可选）" fieldLabel="Bundle ID（可选）" apps={settingsApps.apps} loading={settingsApps.loading} value={draft.packageName} onChange={name => setDraft({ ...draft, packageName: name })} clearable hint="从已安装应用中选择或输入 Bundle ID；每条用例开始时自动启动应用。"/></div>
    </div><footer><label className="checkbox-label"><input type="checkbox" checked={draft.continueOnFailure} onChange={e => setDraft({ ...draft, continueOnFailure: e.target.checked })}/>用例失败后继续执行后续用例</label><button className="button primary" onClick={() => void action('settings', async () => { await saveSettings({ ...settings, maxConcurrency: draft.maxConcurrency, caseTimeout: draft.caseTimeout, packageName: draft.packageName, continueOnFailure: draft.continueOnFailure }); notice('执行设置已保存'); })}><Check size={16}/>保存执行设置</button></footer></section>
    {logs && <dialog ref={dialogRef} className="modal wide" aria-labelledby="simulator-log-title" onCancel={() => setLogs(undefined)}><header className="modal-head"><div><h2 id="simulator-log-title">Simulator 运行日志</h2><p>{logs.label} · {logs.id} · 最近两分钟</p></div><button className="icon-button" aria-label="关闭日志" onClick={() => setLogs(undefined)}><X size={20}/></button></header><div className="modal-body"><DeviceLogs deviceId={logs.id}/></div></dialog>}
  </>;
}
