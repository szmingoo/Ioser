import React, { useEffect, useRef, useState } from 'react';
import { Check, Download, FileText, Layers3, Loader2, MonitorSmartphone, Play, RefreshCw, X } from 'lucide-react';
import { DeviceLogs } from './DeviceLogs';
import { selectedDeviceIds } from '../shared/devices';
import type { Device, Settings } from '../shared/types';

type Props = { devices: Device[]; selected: string[]; setSelected: React.Dispatch<React.SetStateAction<string[]>>; busy: boolean; refresh: () => Promise<void>; onDevices: (devices: Device[]) => void; settings: Settings; saveSettings: (settings: Settings) => Promise<void>; notice: (text: string, error?: boolean) => void; onImage: (image: { title: string; src: string }) => void; openInstallation: () => void };
const errorText = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+': Error: /, '');
const deviceStatus: Record<string, string> = { device: '已连接', shutdown: '未启动', unconfigured: '待启动 WDA', offline: 'WDA 未连接' };
export function SimulatorPage({ devices, selected, setSelected, busy, refresh, onDevices, settings, saveSettings, notice, onImage, openInstallation }: Props) {
  const [task, setTask] = useState('');
  const [draft, setDraft] = useState(settings);
  const [logs, setLogs] = useState<Device>();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (logs) dialogRef.current?.showModal(); }, [logs]);
  async function action(key: string, work: () => Promise<void>) {
    setTask(key); try { await work(); } catch (e) { notice(errorText(e), true); } finally { setTask(''); }
  }
  return <>
    <div className="page-heading"><div><div className="eyebrow">IOS SIMULATOR CONNECTIONS</div><h1>模拟器配置</h1><p>连接本机 Xcode iOS Simulator，多设备并发执行测试。</p></div><div className="button-group"><button className="button" onClick={openInstallation}><Download size={16}/>前往安装升级</button><button className="button primary" disabled={busy || !!task} onClick={() => void refresh()}><RefreshCw size={16} className={busy ? 'spin' : ''}/>检测模拟器</button></div></div>
    <div className="info-banner"><MonitorSmartphone size={20}/><div><strong>Xcode iOS Simulator</strong><p>先启动 Simulator，再启动 WDA。首次编译 WDA 约需 1–4 分钟；每台设备使用独立端口。支持的机型和 iOS 版本以当前 Xcode 已安装的 Runtime 为准。</p></div><span className="tag">仅模拟器 · .app</span></div>
    <section className="devices-section"><div className="section-heading"><h2>可用模拟器 <span className="count-pill">{devices.length}</span></h2><span>{selected.length} 台已选中 · 每台执行完整的所选用例</span></div>
      <div className="device-grid">{devices.map(device => <article key={device.id} className={`device-card ${selected.includes(device.id) ? 'selected' : ''}`}>
        <div className="device-card-top"><span className="device-icon"><MonitorSmartphone size={29}/></span><input type="checkbox" aria-label={`选择实例 ${device.id}`} disabled={device.state !== 'device'} checked={selected.includes(device.id)} onChange={e => setSelected(previous => e.target.checked ? [...previous, device.id] : previous.filter(id => id !== device.id))}/></div>
        <h3>{device.label}</h3><code>{device.id}</code>{device.modelIdentifier && <small className="simulator-endpoint">设备类型 {device.modelIdentifier}</small>}{device.wdaUrl && <small className="simulator-endpoint">{device.wdaUrl}</small>}
        <div className="device-card-bottom"><span className={`device-state ${device.state === 'device' ? 'online' : ''}`}><span/>{deviceStatus[device.state] || device.state}</span><div className="device-card-actions">
          {device.simulatorState !== 'Booted' ? <button className="text-link" disabled={!!task} onClick={() => void action(device.id, async () => { onDevices(await window.api.bootSimulator(device.id)); notice('Simulator 已启动'); })}>{task === device.id ? <Loader2 size={14} className="spin"/> : <Play size={14}/>}启动模拟器</button> : <>
            {device.state !== 'device' && <button className="text-link" disabled={!!task} onClick={() => void action(device.id, async () => { const found = await window.api.startWda(device.id); onDevices(found); setSelected(previous => selectedDeviceIds(found, [...previous, device.id])); notice('WDA 已连接，模拟器已选中'); })}>{task === device.id ? <Loader2 size={14} className="spin"/> : <Play size={14}/>}启动 WDA</button>}
            <button className="text-link" disabled={!!task} onClick={() => void action(`screen-${device.id}`, async () => onImage({ title: device.label, src: await window.api.screenshot(device.id) }))}>查看截图</button>
            <button className="text-link" onClick={() => setLogs(device)}><FileText size={14}/>运行日志</button>
          </>}
        </div></div>
      </article>)}</div>
      {!devices.length && <div className="device-empty"><MonitorSmartphone size={35}/><h3>{busy ? '正在检测 Simulator…' : '尚未找到可用 iOS Simulator'}</h3><p>请在 Mac 上安装完整 Xcode，在 Settings → Components 下载 iOS Runtime，<br/>并在 Devices and Simulators 中创建模拟器后重新检测。</p></div>}
      {task && <p className="stability-start-hint" role="status"><Loader2 size={14} className="spin"/> 正在处理，请等待完成。WDA 首次启动日志位于数据目录的 wda 文件夹。</p>}
    </section>
    <section className="config-card execution-config"><header><span className="stat-icon purple"><Layers3 size={21}/></span><div><h2>执行设置</h2><p>多模拟器并行，同一模拟器内按用例顺序执行。</p></div></header><div className="execution-fields">
      <label className="field">最大并发实例数<input type="number" min={1} max={16} aria-label="最大并发实例数" value={draft.maxConcurrency} onChange={e => setDraft({ ...draft, maxConcurrency: Number(e.target.value) })}/><small>范围 1–16，请根据 Mac 和模型服务性能调整。</small></label>
      <label className="field">单条用例超时（秒）<input type="number" min={30} max={3600} value={draft.caseTimeout} onChange={e => setDraft({ ...draft, caseTimeout: Number(e.target.value) })}/></label>
      <label className="field">Bundle ID（可选）<input placeholder="com.example.app" value={draft.packageName} onChange={e => setDraft({ ...draft, packageName: e.target.value })}/><small>填写后每条用例开始时自动启动应用。</small></label>
    </div><footer><label className="checkbox-label"><input type="checkbox" checked={draft.continueOnFailure} onChange={e => setDraft({ ...draft, continueOnFailure: e.target.checked })}/>用例失败后继续执行后续用例</label><button className="button primary" onClick={() => void action('settings', async () => { await saveSettings({ ...settings, maxConcurrency: draft.maxConcurrency, caseTimeout: draft.caseTimeout, packageName: draft.packageName, continueOnFailure: draft.continueOnFailure }); notice('执行设置已保存'); })}><Check size={16}/>保存执行设置</button></footer></section>
    {logs && <dialog ref={dialogRef} className="modal wide" onCancel={() => setLogs(undefined)}><header className="modal-head"><div><h2>Simulator 运行日志</h2><p>{logs.label} · 最近两分钟</p></div><button className="icon-button" aria-label="关闭日志" onClick={() => setLogs(undefined)}><X size={20}/></button></header><div className="modal-body"><DeviceLogs deviceId={logs.id}/></div></dialog>}
  </>;
}
