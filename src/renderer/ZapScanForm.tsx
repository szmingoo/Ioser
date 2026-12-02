import React, { useEffect, useRef, useState } from 'react';
import { Play, Plus, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { AuthHeader, Device, InstalledApplication, ZapScanInput } from '../shared/types';
import { parseAuthFile, validateAuthHeaders } from '../shared/zap-auth';
import { PackagePicker } from './PackagePicker';

type Props = {
  devices: Device[]; devicesBusy: boolean; refreshDevices: () => Promise<void>;
  disabled: boolean; configured: boolean; onStart: (input: ZapScanInput) => Promise<void>;
};
const errorText = (cause: unknown) => String(cause instanceof Error ? cause.message : cause).replace(/^Error invoking remote method '[^']+': Error: /, '');

export function ZapScanForm({ devices, devicesBusy, refreshDevices, disabled, configured, onStart }: Props) {
  const [instance, setInstance] = useState('');
  const [name, setName] = useState('');
  const [apps, setApps] = useState<{ deviceId: string; items: InstalledApplication[] }>();
  const [revision, setRevision] = useState(0);
  const [target, setTarget] = useState('');
  const [headers, setHeaders] = useState<AuthHeader[]>([]);
  const [error, setError] = useState('');
  const [appsError, setAppsError] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const online = devices.filter(device => device.simulatorState === 'Booted');
  const deviceId = online.some(device => device.id === instance) ? instance : '';
  const installed = apps?.deviceId === deviceId ? apps.items : undefined;
  const packageName = installed?.some(app => app.packageName === name) ? name : '';

  useEffect(() => {
    let current = true;
    setAppsError('');
    if (deviceId) void window.api.applications(deviceId).then(items => {
      if (current) setApps({ deviceId, items });
    }).catch(cause => { if (current) { setApps(undefined); setAppsError(errorText(cause)); } });
    return () => { current = false; };
  }, [deviceId, revision]);
  useEffect(() => {
    setTarget(''); setHeaders([]); setError('');
  }, [deviceId, name]);

  function updateHeader(index: number, change: Partial<AuthHeader>) {
    setHeaders(rows => rows.map((row, i) => i === index ? { ...row, ...change } : row)); setError('');
  }
  const fileRevision = useRef(0);
  useEffect(() => () => { fileRevision.current++; }, [deviceId, packageName, target]);
  async function importFile(selected?: File) {
    if (!selected) return;
    const revision = ++fileRevision.current;
    try {
      if (selected.size > 64 * 1024) throw new Error('凭据文件不能超过 64 KB。');
      const imported = parseAuthFile(await selected.text());
      if (revision === fileRevision.current) { setHeaders(imported); setError(''); }
    } catch (cause) { if (revision === fileRevision.current) setError(errorText(cause)); }
  }

  return <form className="zap-form" onSubmit={event => {
    event.preventDefault();
    if (!deviceId || !packageName || !configured || disabled) return;
    try { const auth = validateAuthHeaders(headers); setError(''); void onStart({ deviceId, packageName, targetUrl: target.trim(), headers: auth }); }
    catch (cause) { setError(errorText(cause)); }
  }}>
    <fieldset disabled={disabled}>
      <div className="zap-device-fields">
        <label className="field">iOS Simulator<select aria-label="iOS Simulator" required value={deviceId} onChange={event => { setInstance(event.target.value); setName(''); }}>
          <option value="">{online.length ? '选择已启动的模拟器' : '没有已启动的模拟器'}</option>{online.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}
        </select></label>
        <PackagePicker key={deviceId} label="扫描应用" apps={installed || []} loading={Boolean(deviceId && !installed && !appsError)}
          disabled={disabled || !deviceId} value={name} onChange={setName}/>
        <button type="button" className="button" disabled={devicesBusy} onClick={() => void refreshDevices().then(() => setRevision(value => value + 1))}><RefreshCw size={14}/>刷新实例与应用</button>
      </div>
      {appsError && <p role="alert" className="error-banner">{appsError}</p>}
      <label className="field">应用接口地址<input type="url" required disabled={!packageName} placeholder="https://api.example.com/profile" value={target} onChange={event => {
        const next = event.target.value;
        if (headers.length) { try { if (new URL(next).origin !== new URL(target).origin) setHeaders([]); } catch { setHeaders([]); } }
        setTarget(next);
      }}/>
        <small>这是 ZAP 实际检查的目标 URL，需要能从 ZAP 服务访问。请填写要检查的具体接口。</small>
      </label>
      <div className="zap-auth-heading"><strong>目标鉴权 Header（可选）</strong><div className="button-group">
        <button className="button" type="button" disabled={!target || headers.length >= 20} onClick={() => setHeaders([...headers, { key: '', value: '' }])}><Plus size={14}/>添加 Header</button>
        <button className="button" type="button" disabled={!target} onClick={() => file.current?.click()}><Upload size={14}/>导入登录凭据</button>
        <input type="file" ref={file} hidden accept=".json,application/json" aria-label="JSON 登录凭据" onChange={event => { const selected = event.target.files?.[0]; event.target.value = ''; void importFile(selected); }}/>
      </div></div>
      {headers.map((row, i) => <div className="zap-header-row" key={i}>
        <input aria-label={'Header 键 ' + (i + 1)} required placeholder="Authorization" value={row.key} autoComplete="off" onChange={event => updateHeader(i, { key: event.target.value })}/>
        <input aria-label={'Header 值 ' + (i + 1)} required type="password" autoComplete="off" placeholder="Bearer …" value={row.value} onChange={event => updateHeader(i, { value: event.target.value })}/>
        <button type="button" className="icon-button" aria-label={'删除 Header ' + (i + 1)} onClick={() => setHeaders(headers.filter((_, pos) => pos !== i))}><Trash2 size={14}/></button>
      </div>)}
      <p className="security-hint">导入凭据会把 JSON 中的 username 和 password 转成 HTTP Basic 请求头。它适用于使用 Basic 鉴权的接口。Token 或 Cookie 可填写 Header 键值。ZAP 会话历史可能保留这些请求。</p>
      {error && <p role="alert" className="error-banner">{error}</p>}
      <footer><span>检查所选接口的响应头、传输协议和允许的 HTTP 方法。</span><button className="button primary" disabled={!configured || !deviceId || !packageName || !target.trim()}><Play size={15}/>开始扫描</button></footer>
    </fieldset>
  </form>;
}
