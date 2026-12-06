import  React,  {  useEffect,  useMemo,  useRef,  useState  }  from  'react';
import { Download, FileText, Loader2, Play, RefreshCw, Settings2, ShieldAlert, Square } from 'lucide-react';
import type { Device, SecurityConfig, SecurityScan, SecurityScanDetail, SecurityScanInput, SecuritySeverity } from '../shared/types';
import  {  chineseMobSF  }  from  '../shared/mobsf-chinese';
import { PackagePicker } from './PackagePicker';
import { useInstalledApplications } from './useInstalledApplications';

const  api  =  window.api;
const  labels:  Record<SecurityScan['status'],  string>  =  {  running:  '扫描中',  completed:  '已完成',  partial:  '部分完成',  failed:  '扫描失败',  cancelled:  '已取消等待',  interrupted:  '已中断'  };
const  severityLabels:  Record<SecuritySeverity,  string>  =  {  high:  '高风险',  warning:  '警告',  low:  '低风险',  info:  '提示',  secure:  '安全项',  unknown:  '待确认'  };
const  mobsfLevels:  SecuritySeverity[]  =  ['high',  'warning',  'info',  'secure',  'unknown'];
const phases = ['读取已安装应用', '传送至 MobSF', '静态分析', '保存报告'];
const phaseIndex = { preparing: 0, uploading: 1, scanning: 2, reporting: 3, exploring: 4, finished: 4 };
const  time  =  (value:  string)  =>  new  Date(value).toLocaleString('zh-CN',  {  hour12:  false  });
const  message  =  (error:  any)  =>  String(error?.message  ||  error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const  upsert  =  (all:  SecurityScan[],  record:  SecurityScan)  =>  [record,  ...all.filter(item  =>  item.id  !==  record.id)].sort((a,  b)  =>  b.startedAt.localeCompare(a.startedAt));

export  function  SecurityPage({  notice,  onConfigure,  deploying,  deploymentRevision, devices,  devicesBusy,  refreshDevices, selection, onSelection  }:  {
    deploying:  boolean;  deploymentRevision:  number; devices:  Device[];  devicesBusy:  boolean;
    selection: SecurityScanInput; onSelection: (value: SecurityScanInput) => void;
    refreshDevices:  ()  =>  Promise<void>;  notice:  (message:  string,  error?:  boolean)  =>  void;  onConfigure:  ()  =>  void
})  {
    const  [config,  setConfig]  =  useState<SecurityConfig>({  baseUrl:  'http://127.0.0.1:18001',  apiKey:  ''  });
    const  [credentialWarning,  setCredentialWarning]  =  useState('');
    const  [scans,  setScans]  =  useState<SecurityScan[]>([]);
    const  [record,  setRecord]  =  useState<SecurityScanDetail>();
    const  [activeId,  setActiveId]  =  useState('');
    const  [loading,  setLoading]  =  useState(true);
    const  [busy,  setBusy]  =  useState(false);
    const  [error,  setError]  =  useState('');
    const  [filter,  setFilter]  =  useState('all');
    const  [search,  setSearch]  =  useState('');
    const  [pagination,  setPagination]  =  useState(1);
    const  selected  =  useRef(''),  alive  =  useRef(true),  logs  =  useRef<HTMLPreElement>(null);
    const latestUpdate = useRef<SecurityScanDetail>(undefined);
    const  appliedDeployment  =  useRef(deploymentRevision);
    const  running  =  Boolean(activeId);
    const booted = devices.filter(device => device.simulatorState === 'Booted' || device.state === 'device');
    const deviceId = booted.find(device => device.id === selection.deviceId)?.id ?? booted[0]?.id ?? '';
    const packageName = selection.deviceId === deviceId ? selection.packageName : '';
    const { applications, refresh: refreshApps } = useInstalledApplications(deviceId || undefined, true);
    const disabled = running || busy || loading || deploying;
    const validApp = applications?.items.some(item => item.packageName === packageName);
    const canStart = !disabled && !devicesBusy && Boolean(deviceId && validApp && config.apiKey);
    async  function  open(id:  string)  {
        selected.current  =  id;  setLoading(true);  setFilter('all');
        try  {
            const  next  =  await  api.securityRead(id);
            if  (alive.current  &&  selected.current  ===  id)  setRecord(previous  =>  previous?.id  ===  id  &&  previous.status  !==  'running'  &&  next.status  ===  'running'  ?  previous  :  next);
        }  catch  (cause)  {  if  (alive.current)  setError(message(cause));  }
        finally  {  if  (alive.current  &&  selected.current  ===  id)  setLoading(false);  }
    }
    useEffect(()  =>  {
        alive.current  =  true;  let  updated  =  false;
        const  unsubscribe  =  api.onSecurity(next  =>  {
            latestUpdate.current = next;
            updated  =  true;  setScans(all  =>  upsert(all,  next));
            setActiveId(previous  =>  next.status  ===  'running'  ?  next.id  :  previous  ===  next.id  ?  ''  :  previous);
            if  (next.status  ===  'running')  selected.current  =  next.id;
            if  (selected.current  ===  next.id)  setRecord(next);
        });
        void  api.securityState().then(async  state  =>  {
            if  (!alive.current)  return;
            setConfig(state.config);  setCredentialWarning(state.credentialWarning  ||  '');
            setScans(all  =>  {
                const  merged  =  new  Map(state.scans.map(scan  =>  [scan.id,  scan]));
                for  (const  scan  of  all)  merged.set(scan.id,  scan);
                return  [...merged.values()].sort((a,  b)  =>  b.startedAt.localeCompare(a.startedAt));
            });
            if  (!updated)  setActiveId(state.activeId  ||  '');
            const  id  =  selected.current  ||  state.activeId  ||  state.scans[0]?.id;
            if  (id)  await  open(id);  else  setLoading(false);
        }).catch(cause  =>  {  if  (alive.current)  {  setLoading(false);  setError(message(cause));  }  });
        return  ()  =>  {  alive.current  =  false;  unsubscribe();  };
    },  []);
    useEffect(()  =>  {
        if  (appliedDeployment.current  ===  deploymentRevision)  return;
        appliedDeployment.current  =  deploymentRevision;
        let  cancelled  =  false;
        void  api.securityState().then(state  =>  {
            if  (cancelled)  return;
            setConfig(state.config);  setCredentialWarning(state.credentialWarning  ||  '');
        }).catch(cause  =>  {  if  (!cancelled)  setError(message(cause));  });
        return  ()  =>  {  cancelled  =  true;  };
    },  [deploymentRevision]);
    useEffect(()  =>  {  setPagination(1);  },  [record?.id,  filter,  search]);
    useEffect(()  =>  {  if  (running  &&  logs.current)  logs.current.scrollTop  =  logs.current.scrollHeight;  },  [record?.logs,  running]);
    const findings = useMemo(() => (record?.findings || []).map(item => ({ item, chinese: chineseMobSF(item) }))
        .filter(({ item, chinese }) => (filter === 'all' || item.severity === filter)
            && [item.title, item.description, item.category, ...item.evidence, ...item.references,
                chinese?.title, chinese?.summary, chinese?.original, ...(chinese?.evidence || []), ...(chinese?.references || [])]
                .join(' ').toLowerCase().includes(search.toLowerCase())),
    [record?.findings, filter, search]);
    const  pages  =  Math.max(1,  Math.ceil(findings.length  /  30));
    async  function  attempt(action:  ()  =>  Promise<void>)  {
        setBusy(true);  setError('');
        try  {  await  action();  }  catch  (cause)  {  if  (alive.current)  setError(message(cause));  }
        finally  {  if  (alive.current)  setBusy(false);  }
    }
    async  function  start(request:  Promise<SecurityScanDetail>)  {
        const initial = await request;
        const next = latestUpdate.current?.id === initial.id ? latestUpdate.current : initial;
        selected.current = next.id;
        setActiveId(next.status === 'running' ? next.id : '');
        setScans(all => upsert(all, next));
        setRecord(next);
        if (next.status === 'running') notice('安全扫描已开始，切换页面后仍会继续');
    }
    async  function  exportReport(format:  'json'  |  'pdf')  {  const  file  =  record  &&  await  api.securityExport(record.id,  format);  if  (file)  notice('报告已导出');  }
    return  <div  className="security-page">
        <div  className="page-heading">
            <div><div  className="eyebrow">应用专项测试</div><h1>安全扫描</h1><p>使用 MobSF 对模拟器中已安装的应用进行静态安全分析。</p></div>
        </div>
        <form className="config-card security-controls security-scan-form" onSubmit={event => {
            event.preventDefault();
            if (canStart) void attempt(() => start(api.securityStart({ deviceId, packageName })));
        }}>
            <header><h2>测试配置</h2><span className={`security-status ${running ? 'is-running' : ''}`}>{running ? labels.running : '就绪'}</span></header>
            <div className="security-service-summary">
                <p>{config.apiKey ? `MobSF 服务：${config.baseUrl}` : '请先保存 MobSF 连接配置。'}</p>
                <button type="button" className="button" onClick={onConfigure}><Settings2 size={15}/>连接配置</button>
            </div>
            {credentialWarning && <div className="error-banner" role="alert">{credentialWarning}</div>}
            <fieldset disabled={disabled}>
                <div className="security-device-fields">
                    <label className="field">测试设备<select aria-label="测试设备" value={deviceId} disabled={devicesBusy}
                        onChange={event => onSelection({ deviceId: event.target.value, packageName: '' })}>
                        {!booted.length && <option value="">没有已启动的模拟器</option>}
                        {booted.map(device => <option key={device.id} value={device.id}>{device.label} · {device.id}</option>)}
                    </select></label>
                    <PackagePicker key={deviceId} label="扫描应用" apps={applications?.items ?? []} value={packageName}
                        loading={Boolean(deviceId && !applications)} disabled={disabled || !deviceId}
                        onChange={value => onSelection({ deviceId, packageName: value })}/>
                </div>
                {applications?.error && <p className="error-banner" role="alert">{applications.error}</p>}
                <p className="security-hint">{deviceId ? '请选择当前设备中已安装的应用。' : '请在模拟器配置中启动一台模拟器。'}</p>
            </fieldset>
            <footer>
                <div className="button-group">
                    <button type="button" className="button" disabled={disabled || devicesBusy}
                        onClick={() => void attempt(refreshDevices)}><RefreshCw size={14}/>刷新设备</button>
                    <button type="button" className="button" disabled={disabled || !deviceId}
                        onClick={refreshApps}>刷新应用</button>
                </div>
                {running ? <button type="button" className="button danger-fill" disabled={busy} onClick={() => void attempt(async () => {
                    setRecord(await api.securityCancel(activeId));
                    setActiveId('');
                })}><Square size={14}/>取消等待</button>
                    : <button type="submit" className="button primary" disabled={!canStart}>
                        {busy ? <Loader2 size={15} className="spin"/> : <Play size={15}/>}开始扫描
                    </button>}
            </footer>
        </form>
        {error  &&  <div  className="error-banner"  role="alert">{error}</div>}
        {running  &&  <div  className="security-progress"  role="status">{phases.map((phase,  i)  =>  <div  key={phase}  className={i  <  phaseIndex[record?.phase  ||  'preparing']  ?  'is-done'  :  i  ===  phaseIndex[record?.phase  ||  'preparing']  ?  'is-current'  :  ''}><span>{i  +  1}</span>{phase}</div>)}{record?.phase !== 'preparing' && <small>取消等待仅停止本机接收结果，MobSF 服务端可能继续分析。</small>}</div>}
        <div  className="performance-history"><label  htmlFor="security-record">历史记录</label><select  id="security-record"  aria-label="安全扫描记录"  value={record?.id  ||  ''}  disabled={running  ||  loading  ||  busy  ||  !scans.length}  onChange={event  =>  void  open(event.target.value)}>{!scans.length  &&  <option  value="">暂无安全记录</option>}{scans.map(item  =>  <option  key={item.id}  value={item.id}>{time(item.startedAt)}  ·  {item.fileName}  ·  {labels[item.status]}</option>)}</select></div>
        {record  ?  <>
            <div  className="stability-result-heading">
                <div><strong>{record.appName  ||  record.fileName}</strong>
                    <p>{[record.packageName  ||  '正在识别应用',  record.versionName, record.deviceLabel ?? record.runtime?.deviceLabel, time(record.startedAt)].filter(Boolean).join('  ·  ')}</p>
                </div>
                <span  className={'security-status'  +  (record.status  ===  'failed'  ?  '  is-failed'  :  '')}>{labels[record.status]}</span>
            </div>
            {record.error  &&  <div  className="error-banner"  role="alert">{record.error}</div>}
            {record.staticError && <div className="error-banner" role="alert">MobSF 静态分析失败。{record.staticError}</div>}
            {record.scopeNotes  &&  <details  className="security-scope"><summary>Simulator  构建  ·  扫描范围与适用说明</summary>{record.scopeNotes.map(note  =>  <p  key={note}>{note}</p>)}</details>}
            {record.reportWarning  &&  <p  className="security-hint">{record.reportWarning}</p>}
            {record.reportReady  &&  <>
                <div  className="security-metrics">{mobsfLevels.map(level  =>  <button  key={level}  className={`security-metric  ${level}  ${filter  ===  level  ?  'selected'  :  ''}`}  onClick={()  =>  setFilter(previous  =>  previous  ===  level  ?  'all'  :  level)}><span>{severityLabels[level]}</span><strong>{record.counts[level]  ??  0}</strong></button>)}</div>
                <section  className="security-results">
                    <header><h2>MobSF 静态分析  <small>{record.findingCount}  项</small></h2><div  className="button-group">
                        <button  className="button"  disabled={busy}  onClick={()  =>  void  attempt(()  =>  api.securityReport(record.id,  'html'))}><FileText  size={14}/>查看报告</button>
                        <button  className="button"  disabled={busy  ||  !record.pdfReady}  onClick={()  =>  void  attempt(()  =>  api.securityReport(record.id,  'pdf'))}>MobSF  原始  PDF</button>
                        <button  className="button"  disabled={busy}  onClick={()  =>  void  attempt(()  =>  exportReport('json'))}><Download  size={14}/>导出 JSON</button>
                        <button  className="button"  disabled={busy  ||  !record.pdfReady}  onClick={()  =>  void  attempt(()  =>  exportReport('pdf'))}>导出  PDF</button>
                    </div></header>
                    <div  className="security-filters"><input  aria-label="搜索安全检查项"  placeholder="搜索风险、描述或文件路径"  value={search}  onChange={event  =>  setSearch(event.target.value)}/><select  aria-label="安全风险等级"  value={filter}  onChange={event  =>  setFilter(event.target.value)}><option  value="all">全部等级</option>{mobsfLevels.map(level  =>  <option  key={level}  value={level}>{severityLabels[level]}</option>)}</select></div>
                    <p  className="security-hint">以下为归类后的检查项。完整分析结果见 MobSF 原始 PDF 或 JSON。敏感权限与疑似密钥需结合业务确认。</p>
                    {findings.slice((Math.min(pagination, pages) - 1) * 30, Math.min(pagination, pages) * 30).map(({ item, chinese }) => <details className="security-finding" key={record.id + item.id}><summary><span className={`security-risk ${item.severity}`}>{severityLabels[item.severity]}</span><strong>{chinese?.title || item.title}</strong><small>{item.category}</small></summary><div>
                        <p className="security-hint">{chinese?.summary || '请结合下方证据及原始报告确认。'}</p>
                        {chinese && <details className="mobsf-original"><summary>查看 MobSF 原文</summary><pre>{chinese.rawOriginal || [item.title, item.description].filter(Boolean).join('\n\n')}</pre></details>}
                        {chinese?.evidence?.length ? <><h4>位置与证据</h4><pre>{chinese.evidence.join('\n')}</pre></> : item.evidence.length > 0 && <><h4>位置与证据</h4><pre>{item.evidence.join('\n')}</pre></>}
                        {chinese?.references?.length ? <><h4>参考信息</h4><pre>{chinese.references.join('\n')}</pre></> : item.references.length > 0 && <><h4>参考信息</h4><pre>{item.references.join('\n')}</pre></>}
                    </div></details>)}
                    {!findings.length  &&  <div  className="security-no-findings">没有符合筛选条件的检查项</div>}
                    <footer><span>当前筛选  {findings.length}  项  ·  第  {Math.min(pagination,  pages)}  /  {pages}  页</span><div  className="button-group"><button  className="button"  disabled={pagination  <=  1}  onClick={()  =>  setPagination(page  =>  page  -  1)}>上一页</button><button  className="button"  disabled={pagination  >=  pages}  onClick={()  =>  setPagination(page  =>  page  +  1)}>下一页</button></div></footer>
                </section>
            </>}
            <section  className="stability-log-card"><header><h2>扫描日志</h2>{running  &&  <Loader2  size={15}  className="spin"/>}</header><pre  className="stability-log  security-log"  ref={logs}  aria-label="安全扫描日志">{record.logs.length  ?  record.logs.join('\n')  :  '正在等待扫描服务输出…'}</pre></section>
        </>  :  !loading  &&  <div  className="performance-empty"><ShieldAlert  size={35}/><h2>暂无安全记录</h2><p>选择模拟器和已安装的应用后开始扫描。</p></div>}
    </div>;
}
