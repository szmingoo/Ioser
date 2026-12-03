import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, FileArchive, GitCompareArrows, Loader2, Search, Square, X } from 'lucide-react';
import { appChangeLabel, type AppChangeKind, type AppDiffEntry, type AppDiffFile, type AppDiffInput, type AppDiffReport, type AppDiffEvidence, type AppDiffSymbol } from '../shared/app-version-diff';
import { compareAppEvidence } from '../shared/app-version-evidence';
import './app-version-diff.css';

const api = window.api;
const pageSize = 30;
const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': Error: /, '');
function fileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function FilePicker({ label, file, disabled, pick, clear }: {
  label: string; file?: AppDiffFile; disabled: boolean; pick: () => void; clear: () => void;
}) {
  return <div className="app-diff-input">
    <span>{label}</span>
    <div className="app-diff-input-row">
      <FileArchive size={19} aria-hidden="true"/>
      <div><strong title={file?.name}>{file?.name ?? '未选择文件'}</strong>{file && <small>{[file.bundleId, file.version, file.architectures.join(', '), fileSize(file.bytes)].filter(Boolean).join(' · ')}</small>}</div>
      <button className="button" type="button" disabled={disabled} aria-label={`选择${label}`} onClick={pick}>{file ? '更换' : '选择 .app'}</button>
      {file && <button className="icon-button" type="button" disabled={disabled} title={`移除${label}`} aria-label={`移除${label}`} onClick={clear}><X size={16}/></button>}
    </div>
  </div>;
}

function SymbolEvidence({ report, index }: { report: AppDiffReport; index: number }) {
  const [evidence, setEvidence] = useState<AppDiffEvidence>();
  const [error, setError] = useState('');
  const changes = useMemo(() => evidence && compareAppEvidence(evidence), [evidence]);
  useEffect(() => {
    let active = true;
    void api.appDiffEvidence(report.id, index).then(result => { if (active) setEvidence(result); })
      .catch(cause => { if (active) setError(errorText(cause)); });
    return () => { active = false; };
  }, [report.id, index]);
  return <div className="app-diff-method-detail">
    {error ? <div className="error-banner" role="alert">{error}</div> : evidence ? <>
      <div className="app-diff-code-grid">
        {(['baseline', 'target'] as const).map(side => <div key={side}>
          <h3>{side === 'baseline' ? '基准版本' : '新版'}</h3>
          <pre>{changes && evidence[side] ? changes[side].map((line, index) =>
            <span key={index} className={line.added ? 'code-add' : line.removed ? 'code-remove' : undefined}>{line.value}</span>)
            : evidence[side] ?? '此版本无此符号'}</pre>
        </div>)}
      </div>
      {evidence.truncated && <p>仅展示符号开头的字节。差异结论基于整个符号范围。</p>}
    </> : <p className="app-diff-feedback" role="status"><Loader2 className="spin" size={16}/>正在读取符号字节…</p>}
  </div>;
}

export function AppVersionDiffPage() {
  const [selection, setSelection] = useState<Partial<Record<AppDiffInput, AppDiffFile>>>({});
  const [report, setReport] = useState<AppDiffReport>();
  const [busy, setBusy] = useState<'pick' | 'compare' | 'export'>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<AppChangeKind | 'all'>('all');
  const [view, setView] = useState<'symbols' | 'files'>('symbols');
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<number>();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void api.appDiffState().then(state => {
      if (active) { setSelection(state.selection); setReport(state.report); }
    }).catch(cause => { if (active) setError(errorText(cause)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const counts = useMemo(() => {
    const total = { added: 0, removed: 0, changed: 0 };
    for (const method of report?.symbols ?? []) total[method.kind]++;
    return total;
  }, [report]);
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    const entries: readonly (AppDiffEntry | AppDiffSymbol)[] = report?.[view] ?? [];
    return entries.flatMap((item, index) => {
      const text = 'name' in item ? `${item.name} ${item.path} ${item.architecture}` : item.path;
      return (kind === 'all' || kind === item.kind) && text.toLowerCase().includes(term) ? [index] : [];
    });
  }, [report, view, kind, query]);
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));

  async function attempt(action: NonNullable<typeof busy>, task: () => Promise<void>) {
    setBusy(action); setError(''); setNotice('');
    try { await task(); }
    catch (cause) {
      const message = errorText(cause);
      if (message === '已取消对比。') setNotice(message);
      else setError(message);
    } finally { setBusy(undefined); }
  }

  const choose = (input: AppDiffInput, label: string) => <FilePicker label={label} file={selection[input]} disabled={loading || Boolean(busy)}
    pick={() => void attempt('pick', async () => {
      const file = await api.appDiffPick(input);
      if (file) { setSelection(previous => ({ ...previous, [input]: file })); setReport(undefined); }
    })}
    clear={() => void attempt('pick', async () => {
      await api.appDiffClear(input);
      setSelection(previous => ({ ...previous, [input]: undefined }));
      setReport(undefined);
    })}/>;

  function compare() {
    void attempt('compare', async () => {
      const result = await api.appDiffCompare();
      setReport(result); setExpanded(undefined); setView('symbols'); setQuery(''); setKind('all'); setPage(1);
    });
  }

  return <div className="app-diff-page">
    <div className="page-heading">
      <div><h1>版本差异</h1><p>在本机对比两版 iOS Simulator .app 的 Mach-O 符号和包内文件。</p></div>
      {report && <button className="button" disabled={Boolean(busy)} onClick={() => void attempt('export', async () => {
        if (await api.appDiffExport(report.id)) setNotice('差异报告已保存。');
      })}><Download size={16}/>下载差异报告</button>}
    </div>
    <section className="config-card app-diff-inputs" aria-labelledby="app-diff-input-title">
      <h2 id="app-diff-input-title">对比文件</h2>
      <div className="app-diff-input-grid">{choose('baseline', '基准 .app')}{choose('target', '新版 .app')}</div>
      <footer>
        {busy === 'compare' && <p className="app-diff-feedback" role="status"><Loader2 className="spin" size={16}/>正在读取包内文件和 Mach-O 符号…</p>}
        {busy === 'compare' ? <button className="button" onClick={() => void api.appDiffCancel()}><Square size={15}/>取消对比</button>
          : <button className="button primary" disabled={loading || Boolean(busy) || !selection.baseline || !selection.target} onClick={compare}><GitCompareArrows size={16}/>开始对比</button>}
      </footer>
      {error && <div className="error-banner" role="alert">{error}</div>}
      {notice && <div className="connection-reply" role="status">{notice}</div>}
    </section>

    {report && <section className="config-card app-diff-results" aria-labelledby="app-diff-results-title">
      <header><div><h2 id="app-diff-results-title">差异报告</h2><p>{report.baseline.name} → {report.target.name}</p></div></header>
      <div className="app-diff-result-counts">
        <div><span>新增符号</span><strong>{counts.added}</strong></div>
        <div><span>删除符号</span><strong>{counts.removed}</strong></div>
        <div><span>修改符号</span><strong>{counts.changed}</strong></div>
        <div><span>相同符号</span><strong>{report.unchangedSymbols}</strong></div>
      </div>
      <div className="app-diff-result-scope">
        <p>基准 {report.baseline.bundleId} · {report.baseline.version || '版本未知'} · 新版 {report.target.bundleId} · {report.target.version || '版本未知'}</p>
        {report.notes.map(note => <p key={note}>{note}</p>)}
      </div>
      <div className="app-diff-result-toolbar">
        <div className="app-diff-tabs" role="group" aria-label="差异内容">
          <button className="button" aria-pressed={view === 'symbols'} onClick={() => { setView('symbols'); setExpanded(undefined); setPage(1); }}>Mach-O 符号</button>
          <button className="button" aria-pressed={view === 'files'} onClick={() => { setView('files'); setExpanded(undefined); setPage(1); }}>包内文件 ({report.files.length})</button>
        </div>
        <label className="search-box"><Search size={15}/><input aria-label="搜索差异" value={query} placeholder={view === 'symbols' ? '搜索符号、架构或文件路径' : '搜索文件路径'} onChange={event => { setQuery(event.target.value); setExpanded(undefined); setPage(1); }}/></label>
        <select aria-label="差异类型" value={kind} onChange={event => { setKind(event.target.value as typeof kind); setExpanded(undefined); setPage(1); }}>
          <option value="all">全部变化</option>{Object.entries(appChangeLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {filtered.length ? <ul className="app-diff-result-list">
        {filtered.slice((page - 1) * pageSize, page * pageSize).map(index => {
          const item = report[view][index];
          return <li key={`${view}-${index}`}>
            <div className="app-diff-result-row"><span className="app-diff-kind" data-kind={item.kind}>{appChangeLabel[item.kind]}</span>
              <code>{'name' in item ? <>{item.name}<small>{item.architecture} · {item.path}</small></> : item.path}</code>
              <small>{item.baselineBytes === undefined ? '—' : fileSize(item.baselineBytes)} → {item.targetBytes === undefined ? '—' : fileSize(item.targetBytes)}</small>
              {view === 'symbols' && <button className="button" type="button" aria-expanded={expanded === index}
                onClick={() => setExpanded(expanded === index ? undefined : index)}>{expanded === index ? '收起差异' : '查看字节差异'}</button>}
            </div>
            {view === 'symbols' && expanded === index && <SymbolEvidence report={report} index={index}/>}
          </li>;
        })}
      </ul> : <p className="app-diff-result-empty">{query || kind !== 'all' ? '没有符合筛选条件的差异。' : view === 'symbols' ? '未发现可匹配的符号差异。' : '包内文件未发现差异。'}</p>}
      {pages > 1 && <nav className="table-footer" aria-label="差异分页"><span>共 {filtered.length} 条</span><div className="pagination">
        <button aria-label="上一页差异" disabled={page === 1} onClick={() => { setPage(page - 1); setExpanded(undefined); }}><ChevronLeft size={16}/></button>
        <span>{page} / {pages}</span><button aria-label="下一页差异" disabled={page === pages} onClick={() => { setPage(page + 1); setExpanded(undefined); }}><ChevronRight size={16}/></button>
      </div></nav>}
    </section>}
  </div>;
}
