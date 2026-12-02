import  React,  {  useEffect,  useMemo,  useRef,  useState  }  from  'react';
import  {  Download,  FileArchive,  FileInput,  FileText,  Loader2,  Play,  Settings2,  ShieldAlert,  Square,  Upload  }  from  'lucide-react';
import  type  {  Device,  SecurityApp,  SecurityConfig,  SecurityScan,  SecurityScanDetail,  SecuritySeverity  }  from  '../shared/types';
import  {  chineseMobSF  }  from  '../shared/mobsf-chinese';
import { SecurityRuntimeForm } from './SecurityRuntimeForm';
import  {  ZapScanForm  }  from  './ZapScanForm';

const  api  =  window.api;
const  labels:  Record<SecurityScan['status'],  string>  =  {  running:  '扫描中',  completed:  '已完成',  partial:  '部分完成',  failed:  '扫描失败',  cancelled:  '已取消等待',  interrupted:  '已中断'  };
const  severityLabels:  Record<SecuritySeverity,  string>  =  {  high:  '高风险',  warning:  '警告',  low:  '低风险',  info:  '提示',  secure:  '安全项',  unknown:  '待确认'  };
const  mobsfLevels:  SecuritySeverity[]  =  ['high',  'warning',  'info',  'secure',  'unknown'];
const  zapLevels:  SecuritySeverity[]  =  ['high',  'warning',  'low',  'info',  'unknown'];
const  phases  =  ['准备文件',  '上传  .app',  '静态分析',  '保存报告', 'WDA 运行检查'];
const  phaseIndex  =  {  preparing:  0,  uploading:  1,  scanning:  2,  reporting:  3, exploring: 4, finished: 5  };
const runtimeLabels = { starting: '准备中', running: '探索中', stopping: '停止中', completed: '已完成', stopped: '已停止', failed: '失败', interrupted: '已中断' };
const  time  =  (value:  string)  =>  new  Date(value).toLocaleString('zh-CN',  {  hour12:  false  });
const  message  =  (error:  any)  =>  String(error?.message  ||  error).replace(/^Error invoking remote method '[^']+': Error: /, '');
const  upsert  =  (all:  SecurityScan[],  record:  SecurityScan)  =>  [record,  ...all.filter(item  =>  item.id  !==  record.id)].sort((a,  b)  =>  b.startedAt.localeCompare(a.startedAt));

export  function  SecurityPage({  notice,  onConfigure,  onConfigureZap,  deploying,  deploymentRevision,  zapBusy,  otherRunning, devices,  devicesBusy,  refreshDevices  }:  {
    deploying:  boolean;  deploymentRevision:  number;  zapBusy:  boolean;  otherRunning: boolean; devices:  Device[];  devicesBusy:  boolean;
    refreshDevices:  ()  =>  Promise<void>;  notice:  (message:  string,  error?:  boolean)  =>  void;  onConfigure:  ()  =>  void;  onConfigureZap:  ()  =>  void
})  {
    const  [config,  setConfig]  =  useState<SecurityConfig>({  baseUrl:  'http://127.0.0.1:18001',  apiKey:  ''  });
    const  [zapConfig,  setZapConfig]  =  useState<SecurityConfig>();
    const  [scanMode,  setScanMode]  =  useState<'mobsf'  |  'combined'  |  'zap'>('mobsf');
    const  [credentialWarning,  setCredentialWarning]  =  useState('');
    const  [app,  setApp]  =  useState<SecurityApp>();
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
    const  appliedDeployment  =  useRef(deploymentRevision);
    const  running  =  Boolean(activeId);
    const  zap  =  record?.zapReport;
    const  legacyZap  =  record?.engine  ===  'zap';
    const  target  =  record?.zapTarget;
    const runtime = record?.runtime;
    const runtimeResult = runtime?.result;
    const  isZap  =  !!zap  ||  !!target  ||  legacyZap;
    const  mode  =  running ? target ? 'zap' : runtime ? 'combined' : 'mobsf' : scanMode;
    const  levels  =  isZap  ?  zapLevels  :  mobsfLevels;
    const  severityLabel  =  (level:  SecuritySeverity)  =>  isZap  &&  level  ===  'warning'  ?  '中风险'  :  severityLabels[level];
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
            updated  =  true;  setScans(all  =>  upsert(all,  next));
            setActiveId(previous  =>  next.status  ===  'running'  ?  next.id  :  previous  ===  next.id  ?  ''  :  previous);
            if  (next.status  ===  'running')  selected.current  =  next.id;
            if  (selected.current  ===  next.id)  setRecord(next);
        });
        void  api.securityState().then(async  state  =>  {
            if  (!alive.current)  return;
            setConfig(state.config);  setZapConfig(state.zapConfig);  setApp(state.selectedApp);  setCredentialWarning(state.credentialWarning  ||  '');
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
            setConfig(state.config);  setZapConfig(state.zapConfig);  setCredentialWarning(state.credentialWarning  ||  '');
        }).catch(cause  =>  {  if  (!cancelled)  setError(message(cause));  });
        return  ()  =>  {  cancelled  =  true;  };
    },  [deploymentRevision]);
    useEffect(()  =>  {  setPagination(1);  },  [record?.id,  filter,  search]);
    useEffect(()  =>  {  if  (running  &&  logs.current)  logs.current.scrollTop  =  logs.current.scrollHeight;  },  [record?.logs,  running]);
    const  findings  =  useMemo(()  =>  (record?.findings  ||  []).filter(item  =>  (filter  ===  'all'  ||  item.severity  ===  filter)  &&  `${item.title}  ${item.description}  ${item.category}  ${item.evidence.join('  ')}`.toLowerCase().includes(search.toLowerCase())),  [record?.findings,  filter,  search]);
    const  pages  =  Math.max(1,  Math.ceil(findings.length  /  30));
    async  function  attempt(action:  ()  =>  Promise<void>)  {
        setBusy(true);  setError('');
        try  {  await  action();  }  catch  (cause)  {  if  (alive.current)  setError(message(cause));  }
        finally  {  if  (alive.current)  setBusy(false);  }
    }
    async  function  start(request:  Promise<SecurityScanDetail>)  {
        const  next  =  await  request;  selected.current  =  next.id;
        setActiveId(next.status  ===  'running'  ?  next.id  :  '');  setScans(all  =>  upsert(all,  next));
        setRecord(previous  =>  previous?.id  ===  next.id  ?  previous  :  next);  notice('安全扫描已开始，切换页面后仍会继续');
    }
    async  function  importZap()  {
        const  next  =  await  api.zapImportReport();
        if  (!next  ||  !alive.current)  return;
        selected.current  =  next.id;
        setScans(all  =>  upsert(all,  next));
        setRecord(next);  setFilter('all');  setSearch('');
        notice(`已导入  ${next.findingCount}  项  ZAP  告警`);
    }
    async  function  exportReport(format:  'html' | 'json'  |  'pdf')  {  const  file  =  record  &&  await  api.securityExport(record.id,  format);  if  (file)  notice('报告已导出');  }
    return  <div  className="security-page">
        <div  className="page-heading">
            <div><div  className="eyebrow">应用专项测试</div><h1>安全扫描</h1><p>使用 MobSF 分析 Simulator 应用，运行 WDA 检查，或查看 ZAP 接口结果。</p></div>
            <button  className="button"  disabled={busy  ||  loading  ||  running}  onClick={()  =>  void  attempt(importZap)}  title="选择  ZAP  导出的  Traditional  JSON  Report"><FileInput  size={16}/>导入  ZAP  报告</button>
        </div>
        <section  className="config-card  security-controls">
            <header><div><h2>{{ mobsf: 'MobSF 静态扫描', combined: 'MobSF + WDA 运行检查', zap: 'ZAP 接口检查' }[mode]}</h2></div><span  className={`security-status  ${running  ?  'is-running'  :  ''}`}>{running  ?  labels.running  :  '就绪'}</span></header>
            <label  className="field">扫描方式<select  aria-label="扫描方式"  value={mode}  disabled={running  ||  busy  ||  loading}  onChange={event  =>  setScanMode(event.target.value === 'zap' ? 'zap' : event.target.value === 'combined' ? 'combined' : 'mobsf')}><option  value="mobsf">MobSF  静态扫描</option><option value="combined">MobSF + WDA 运行检查</option><option  value="zap">ZAP  接口检查</option></select></label>
            {mode  ===  'mobsf'  &&  <><fieldset  disabled={running  ||  busy  ||  loading}>
                <div  className="security-app"><FileArchive  size={28}/><div><strong>{app?.name  ||  '选择需要检查的  iOS  Simulator  .app'}</strong><p>{app  ?  `${(app.size  /  1024  **  2).toFixed(2)}  MB  ·  ${app.bundleId}  ·  ${app.architectures.join(',  ')}`  :  '支持  Simulator  .app，展开大小最大  1  GB'}</p></div><button  className="button"  onClick={()  =>  void  attempt(async  ()  =>  {  const  selected  =  await  api.securityChooseApp();  if  (selected)  setApp(selected);  })}><Upload  size={15}/>选择  .app</button></div>
            </fieldset></>}
            {mode !== 'zap' && <>
            <div  className="security-service-summary"><p>{config.apiKey  ?  'MobSF  服务：'  +  config.baseUrl  :  '尚未配置  MobSF  服务，请在项目设置中保存连接配置。'}</p><button  className="button"  onClick={onConfigure}><Settings2  size={15}/>连接配置</button></div>
            {credentialWarning  &&  <div  className="error-banner"  role="alert">{credentialWarning}</div>}</>}
            {mode === 'combined' && !running && <SecurityRuntimeForm devices={devices} devicesBusy={devicesBusy} refreshDevices={refreshDevices}
                disabled={busy || loading || deploying} configured={Boolean(config.apiKey)} otherRunning={otherRunning}
                onStart={input => attempt(() => start(api.securityStartCombined(input)))} notice={notice}/>}
            {mode  ===  'zap'  &&  <><div  className="security-service-summary"><p>{zapConfig?.apiKey  ?  'ZAP  服务：'  +  zapConfig.baseUrl  :  '请先配置  ZAP  服务。'}</p><button  className="button"  onClick={onConfigureZap}><Settings2  size={15}/>连接配置</button></div>
                {!running  &&  <ZapScanForm  devices={devices}  devicesBusy={devicesBusy}  refreshDevices={refreshDevices}  disabled={busy  ||  loading  ||  zapBusy}  configured={!!zapConfig?.apiKey}  onStart={input  =>  attempt(()  =>  start(api.zapStart(input)))}/>}</>}
            {(running  ||  mode  ===  'mobsf')  &&  <footer><p>{mode === 'zap' ? target?.endpoint : mode === 'combined' ? runtime?.deviceLabel : '静态扫描结果需结合业务确认。'}</p>{running  ?  <button  className="button  danger-fill"  disabled={busy}  onClick={()  =>  void  attempt(async  ()  =>  {  const  next  =  await  api.securityCancel(activeId);  setRecord(next);  setActiveId('');  })}><Square  size={14}/>{mode === 'zap' ? '停止检查' : mode === 'combined' ? '停止扫描' : '取消等待'}</button>  :  <button  className="button  primary"  disabled={busy  ||  loading  ||  deploying  ||  !app  ||  !config.apiKey}  onClick={()  =>  app  &&  void  attempt(()  =>  start(api.securityStart(app.id)))}>{busy  ?  <Loader2  className="spin"  size={15}/>  :  <Play  size={15}  fill="currentColor"/>}开始扫描</button>}</footer>}
        </section>
        {error  &&  <div  className="error-banner"  role="alert">{error}</div>}
        {running && mode !== 'zap'  &&  <div  className="security-progress"  role="status">{phases.slice(0, mode === 'combined' ? phases.length : 4).map((phase,  i)  =>  <div  key={phase}  className={i  <  phaseIndex[record?.phase  ||  'preparing']  ?  'is-done'  :  i  ===  phaseIndex[record?.phase  ||  'preparing']  ?  'is-current'  :  ''}><span>{i  +  1}</span>{phase}</div>)}{record?.phase !== 'exploring' && <small>取消等待仅停止本机接收结果，MobSF 服务端可能继续分析。</small>}</div>}
        <div  className="performance-history"><label  htmlFor="security-record">历史记录</label><select  id="security-record"  aria-label="安全扫描记录"  value={record?.id  ||  ''}  disabled={running  ||  loading  ||  busy  ||  !scans.length}  onChange={event  =>  void  open(event.target.value)}>{!scans.length  &&  <option  value="">暂无安全记录</option>}{scans.map(item  =>  <option  key={item.id}  value={item.id}>{time(item.startedAt)}  ·  {item.zapReport  ||  item.zapTarget  ||  item.engine  ===  'zap'  ?  'ZAP'  :  item.runtime ? 'MobSF + WDA' : 'MobSF'}  ·  {item.fileName}  ·  {item.zapReport  ?  '已导入'  :  labels[item.status]}</option>)}</select></div>
        {record  ?  <>
            <div  className="stability-result-heading">
                <div><strong>{record.appName  ||  record.fileName}</strong>
                    <p>{zap  ?  ['ZAP  报告',  zap.siteCount  +  '  个站点',  '导入于  '  +  time(record.startedAt)].join('  ·  ')  :  [record.packageName  ||  '正在识别应用',  record.versionName,  time(record.startedAt)].filter(Boolean).join('  ·  ')}</p>
                    {zap?.generatedAt  &&  <p>原报告生成于  {zap.generatedAt}</p>}{target  &&  <p>{target.deviceLabel}  ·  HEAD  /  OPTIONS</p>}
                </div>
                <span  className={'security-status'  +  (record.status  ===  'failed'  ?  '  is-failed'  :  '')}>{zap  ?  '已导入'  :  labels[record.status]}</span>
            </div>
            {record.error  &&  <div  className="error-banner"  role="alert">{record.error}</div>}
            {record.staticError && <div className="error-banner" role="alert">MobSF 静态分析失败。{record.staticError}</div>}
            {runtime && <section className="security-results" aria-label="WDA 运行检查结果">
                <header><div><h2>WDA 运行检查</h2><p className="security-hint">{runtime.deviceLabel} · {runtimeResult ? runtimeLabels[runtimeResult.status] : runtime.error ? '失败' : record.status === 'running' ? '等待静态分析' : '未运行'}</p></div>
                    {runtimeResult?.reportReady && <button className="button" disabled={busy} onClick={() => void attempt(() => api.stabilityReport(runtimeResult.id))}><FileText size={14}/>查看运行报告</button>}</header>
                {runtimeResult && <p className="security-hint">事件 {runtimeResult.steps} · 页面状态 {runtimeResult.stateCount ?? 0} · 意外退出 {runtimeResult.crashCount} · WDA 超时 {runtimeResult.anrCount} · 规则失败 / 错误 {runtimeResult.ruleFailures} / {runtimeResult.ruleErrors}{runtimeResult.finishReason && ` · ${runtimeResult.finishReason}`}</p>}
                {runtimeResult?.figmaCoverage && <p className="security-hint">Figma 已覆盖 {runtimeResult.figmaCoverage.covered}/{runtimeResult.figmaCoverage.total} · 待确认 {runtimeResult.figmaCoverage.review}</p>}
                {(runtime.error || runtimeResult?.error) && <p className="error-banner" role="alert">{runtime.error || runtimeResult?.error}</p>}
            </section>}
            {record.scopeNotes  &&  <details  className="security-scope"><summary>Simulator  构建  ·  扫描范围与适用说明</summary>{record.scopeNotes.map(note  =>  <p  key={note}>{note}</p>)}</details>}
            {record.reportWarning  &&  <p  className="security-hint">{record.reportWarning}</p>}
            {record.reportReady  &&  <>
                <div  className="security-metrics">{levels.map(level  =>  <button  key={level}  className={`security-metric  ${level}  ${filter  ===  level  ?  'selected'  :  ''}`}  onClick={()  =>  setFilter(previous  =>  previous  ===  level  ?  'all'  :  level)}><span>{severityLabel(level)}</span><strong>{record.counts[level]  ??  0}</strong></button>)}</div>
                <section  className="security-results">
                    <header><h2>{zap  ?  'ZAP  告警'  :  target  ?  'ZAP  检查结果'  :  runtime ? 'MobSF 静态分析' : '检查结果'}  <small>{record.findingCount}  项</small></h2><div  className="button-group">
                        <button  className="button"  disabled={busy}  onClick={()  =>  void  attempt(()  =>  api.securityReport(record.id,  'html'))}><FileText  size={14}/>查看报告</button>
                        {isZap && <button className="button" disabled={busy} onClick={() => void attempt(() => exportReport('html'))}><Download size={14}/>导出 ZAP HTML</button>}
                        {!isZap  &&  <button  className="button"  disabled={busy  ||  !record.pdfReady}  onClick={()  =>  void  attempt(()  =>  api.securityReport(record.id,  'pdf'))}>MobSF  原始  PDF</button>}
                        <button  className="button"  disabled={busy}  onClick={()  =>  void  attempt(()  =>  exportReport('json'))}><Download  size={14}/>{isZap  ?  '导出  JSON  摘要'  :  '导出  JSON'}</button>
                        {!isZap  &&  <button  className="button"  disabled={busy  ||  !record.pdfReady}  onClick={()  =>  void  attempt(()  =>  exportReport('pdf'))}>导出  PDF</button>}
                    </div></header>
                    <div  className="security-filters"><input  aria-label="搜索安全检查项"  placeholder={zap  ?  "搜索告警、描述或受影响地址"  :  "搜索风险、描述或文件路径"}  value={search}  onChange={event  =>  setSearch(event.target.value)}/><select  aria-label="安全风险等级"  value={filter}  onChange={event  =>  setFilter(event.target.value)}><option  value="all">全部等级</option>{levels.map(level  =>  <option  key={level}  value={level}>{severityLabel(level)}</option>)}</select></div>
                    <p  className="security-hint">{zap  ?  '本地摘要包含告警描述、受影响地址和修复建议。'  :  target  ?  '报告包含接口配置发现项、检查范围和修复建议。'  :  '以下为归类后的检查项。完整分析结果见  MobSF  原始  PDF  或原始  JSON；敏感权限与疑似密钥需结合业务确认。'}</p>
                    {findings.slice((Math.min(pagination,  pages)  -  1)  *  30,  Math.min(pagination,  pages)  *  30).map(item  =>  <details  className="security-finding"  key={record.id  +  item.id}><summary><span  className={`security-risk  ${item.severity}`}>{severityLabel(item.severity)}</span><strong>{(!isZap && chineseMobSF(item)?.title) || item.title}</strong><small>{item.category}</small></summary><div>{!isZap && chineseMobSF(item) && <p className="security-hint">{chineseMobSF(item)?.summary}</p>}<pre>{item.description  ||  '请结合下方证据及原始报告确认。'}</pre>{item.evidence.length  >  0  &&  <><h4>{zap  ?  '受影响地址'  :  '位置与证据'}</h4><pre>{item.evidence.join('\n')}</pre></>}{item.references.length  >  0  &&  <><h4>参考信息</h4><pre>{item.references.join('\n')}</pre></>}</div></details>)}
                    {!findings.length  &&  <div  className="security-no-findings">{zap  &&  record.findingCount  ===  0  ?  '这份  ZAP  报告没有告警。'  :  '没有符合筛选条件的检查项'}</div>}
                    <footer><span>当前筛选  {findings.length}  项  ·  第  {Math.min(pagination,  pages)}  /  {pages}  页</span><div  className="button-group"><button  className="button"  disabled={pagination  <=  1}  onClick={()  =>  setPagination(page  =>  page  -  1)}>上一页</button><button  className="button"  disabled={pagination  >=  pages}  onClick={()  =>  setPagination(page  =>  page  +  1)}>下一页</button></div></footer>
                </section>
            </>}
            {!zap  &&  <section  className="stability-log-card"><header><h2>扫描日志</h2>{running  &&  <Loader2  size={15}  className="spin"/>}</header><pre  className="stability-log  security-log"  ref={logs}  aria-label="安全扫描日志">{record.logs.length  ?  record.logs.join('\n')  :  '正在等待扫描服务输出…'}</pre></section>}
        </>  :  !loading  &&  <div  className="performance-empty"><ShieldAlert  size={35}/><h2>暂无安全记录</h2><p>选择  .app  开始  MobSF  扫描，或导入已有的  ZAP  JSON  报告。</p></div>}
    </div>;
}
