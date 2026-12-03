import React, { useEffect, useState } from 'react';
import { Play, RefreshCw } from 'lucide-react';
import type { Device, InstalledApplication, SecurityRuntimeInput } from '../shared/types';
import { PackagePicker } from './PackagePicker';
import { StabilityOptionsFields, stabilityFormOptions, useStabilityRules, validStabilityForm } from './StabilityOptionsFields';

const api = window.api;

export function SecurityRuntimeForm({ devices, devicesBusy, refreshDevices, disabled, configured, otherRunning, onStart, notice }: {
  devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>;
  disabled: boolean; configured: boolean; otherRunning: boolean;
  onStart: (input: SecurityRuntimeInput) => Promise<void>; notice: (text: string) => void;
}) {
  const [instance, setInstance] = useState('');
  const [name, setName] = useState('');
  const [apps, setApps] = useState<{ deviceId: string; revision: number; items: InstalledApplication[] }>();
  const [revision, setRevision] = useState(0);
  const [appsError, setAppsError] = useState('');
  const [ruleError, setRuleError] = useState('');
  const [options, setOptions] = useState(() => stabilityFormOptions(true));
  const connected = devices.filter(device => device.state === 'device');
  const deviceId = connected.some(device => device.id === instance) ? instance : '';
  const installed = apps?.deviceId === deviceId && apps.revision === revision ? apps.items : undefined;
  const packageName = installed?.some(app => app.packageName === name) ? name : '';
  const rules = useStabilityRules(packageName, true, setOptions, setRuleError, notice);

  useEffect(() => {
    let current = true;
    setAppsError(''); setRuleError('');
    if (deviceId) void api.uninstallableApplications(deviceId).then(items => {
      if (current) setApps({ deviceId, revision, items });
    }).catch(cause => {
      if (current) setAppsError(String(cause instanceof Error ? cause.message : cause).replace(/^Error invoking remote method '[^']+': Error: /, ''));
    });
    return () => { current = false; };
  }, [deviceId, revision]);

  const canStart = configured && !otherRunning && !disabled && packageName && !rules.scriptBusy && validStabilityForm(options, true);
  return <form className="security-runtime-form" onSubmit={event => {
    event.preventDefault();
    if (canStart) void onStart({ deviceId, packageName, options });
  }}>
    <fieldset disabled={disabled}>
      <div className="security-runtime-device-fields">
        <label className="field">iOS Simulator<select aria-label="iOS Simulator" required value={deviceId} onChange={event => { setInstance(event.target.value); setName(''); }}>
          <option value="">{connected.length ? '选择已连接 WDA 的模拟器' : '没有已连接 WDA 的模拟器'}</option>
          {connected.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}
        </select></label>
        <PackagePicker key={deviceId} label="扫描应用" apps={installed || []} loading={Boolean(deviceId && !installed && !appsError)}
          disabled={disabled || !deviceId} value={name} onChange={value => { setName(value); setRuleError(''); }}/>
        <button type="button" className="button" disabled={devicesBusy} onClick={() => void refreshDevices().then(() => setRevision(value => value + 1))}><RefreshCw size={14}/>刷新实例与应用</button>
      </div>
      {appsError && <p role="alert" className="error-banner">{appsError}</p>}
      <StabilityOptionsFields exploratory options={options} setOptions={setOptions} rules={rules}/>
      {ruleError && <p role="alert" className="error-banner">{ruleError}</p>}
      <footer><span>{otherRunning ? '请等待当前用例、UI 对比或探索任务结束。' : '先分析已安装的 .app，再启动 WDA 运行检查。'}</span>
        <button className="button primary" disabled={!canStart}><Play size={15}/>开始扫描</button></footer>
    </fieldset>
  </form>;
}
