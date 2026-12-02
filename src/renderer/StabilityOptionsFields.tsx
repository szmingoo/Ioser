import React, { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { FileCode2, X } from 'lucide-react';
import { explorationStillEvents } from '../shared/exploration';
import type { SavedStabilityScript, StabilityOptions } from '../shared/types';

type SetOptions = Dispatch<SetStateAction<StabilityOptions>>;
const api = window.api;
const integer = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;
const validPackage = (name: string) => /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(name);

export function stabilityFormOptions(exploratory: boolean, saved?: StabilityOptions): StabilityOptions {
  const bounded = (value: number | undefined, min: number, max: number, fallback: number) =>
    value !== undefined && integer(value, min, max) ? value : fallback;
  return {
    minutes: bounded(saved?.minutes, exploratory ? 0 : 1, 1440, exploratory ? 20 : 10),
    throttleMs: bounded(saved?.throttleMs, 50, 10000, 300),
    maxEvents: bounded(saved?.maxEvents, 0, 10000000, 0),
    monitorPerformance: typeof saved?.monitorPerformance === 'boolean' ? saved.monitorPerformance : !exploratory,
    takeScreenshots: saved?.takeScreenshots === true,
    figmaLink: exploratory && typeof saved?.figmaLink === 'string' ? saved.figmaLink : undefined,
    // Credentials are intentionally not restored from saved forms or reports.
    login: undefined,
    seed: saved?.seed !== undefined && integer(saved.seed, 0, 0xffffffff) ? saved.seed : undefined,
  };
}

export function validStabilityForm(options: StabilityOptions, exploratory: boolean) {
  return integer(options.minutes, exploratory ? 0 : 1, 1440) && integer(options.throttleMs, 50, 10000) && integer(options.maxEvents, 0, 10000000);
}

export function validExplorationLogin(options: StabilityOptions) {
  const login = options.login;
  return !!login && typeof login.username === 'string' && login.username.trim().length > 0 && typeof login.password === 'string' && login.password.length > 0;
}

export function useStabilityRules(packageName: string, editable: boolean, setOptions: SetOptions, onError: (message: string) => void, notice: (message: string) => void) {
  const revision = useRef(0);
  const [scriptBusy, setBusy] = useState(false);
  const [loadedPackage, setLoadedPackage] = useState('');
  const [savedScripts, setSavedScripts] = useState<SavedStabilityScript[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const errorText = (error: unknown) => String(error instanceof Error ? error.message : error).replace(/^Error invoking remote method '[^']+': Error: /, '');

  useEffect(() => {
    if (!editable) return;
    const current = ++revision.current;
    setOptions(({ script, ...rest }) => rest); setSelectedId('');
    if (!validPackage(packageName)) { setLoadedPackage(packageName); setBusy(false); return; }
    setBusy(true);
    void api.stabilitySavedScript(packageName).then(async script => ({ script, scripts: await api.stabilityScripts() })).then(({ script, scripts }) => {
      if (current !== revision.current) return;
      setOptions(({ script: old, ...rest }) => script ? { ...rest, script } : rest);
      setSavedScripts(scripts);
    }).catch(error => { if (current === revision.current) onError(errorText(error)); })
      .finally(() => { if (current === revision.current) { setLoadedPackage(packageName); setBusy(false); } });
    return () => { revision.current++; };
  }, [packageName, editable, setOptions, onError]);

  async function change(action: 'import' | 'apply' | 'remove') {
    const current = ++revision.current;
    setBusy(true); onError('');
    try {
      if (action === 'remove') {
        await api.stabilityRemoveScript(packageName);
        if (current === revision.current) setOptions(({ script, ...rest }) => rest);
        return;
      }
      const script = action === 'import' ? await api.stabilityScript(packageName) : await api.stabilityApplyScript(packageName, selectedId);
      if (!script || current !== revision.current) return;
      setOptions(previous => ({ ...previous, script }));
      if (action === 'import') {
        setSelectedId('');
        const scripts = await api.stabilityScripts();
        if (current !== revision.current) return;
        setSavedScripts(scripts);
      }
      notice(action === 'import' ? '已导入脚本并设为此应用的默认脚本' : '已应用所选脚本，下次选择此应用时自动加载');
    } catch (error) { if (current === revision.current) onError(errorText(error)); }
    finally { if (current === revision.current) setBusy(false); }
  }
  return { scriptBusy: editable && (scriptBusy || validPackage(packageName) && loadedPackage !== packageName), canUseScript: validPackage(packageName), savedScripts, selectedId, setSelectedId, change };
}

export function StabilityOptionsFields({ exploratory, options, setOptions, rules }: {
  exploratory: boolean; options: StabilityOptions; setOptions: SetOptions; rules: ReturnType<typeof useStabilityRules>;
}) {
  const { scriptBusy, canUseScript, savedScripts, selectedId, setSelectedId, change } = rules;
  const time = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false });
  return <>
    <div className="stability-options">
      <label className="field">测试时长（分钟）<input aria-label="测试时长" type="number" min={exploratory ? 0 : 1} max={1440} value={options.minutes} onChange={event => setOptions(previous => ({ ...previous, minutes: Number(event.target.value) }))}/>{exploratory && <small>0 表示不限制时长</small>}</label>
      <label className="field">操作间隔（毫秒）<input aria-label="操作间隔" type="number" min={50} max={10000} value={options.throttleMs} onChange={event => setOptions(previous => ({ ...previous, throttleMs: Number(event.target.value) }))}/></label>
      <label className="field">探索事件上限<input aria-label="探索事件上限" type="number" min={0} max={10000000} value={options.maxEvents} onChange={event => setOptions(previous => ({ ...previous, maxEvents: Number(event.target.value) }))}/><small>{exploratory ? '0 表示不限制事件数' : '0 表示不限，达到时长或事件上限即结束'}</small></label>
    </div>
    {exploratory && <label className="field">Figma 链接 <span className="field-helper">可选</span>
      <input aria-label="Figma 链接" type="url" maxLength={2000} value={options.figmaLink || ''} placeholder="粘贴 Figma 文件夹、文件或画板链接" onChange={event => setOptions(previous => ({ ...previous, figmaLink: event.target.value }))}/>
      <small>{options.figmaLink?.trim() ? '导入可见画板并匹配设备截图。全部确认覆盖后自动结束，仍可设置时长或事件上限。' : `留空时连续 ${explorationStillEvents} 个事件未发现新的页面或弹窗结构，或先达到时长／事件上限时结束。`}</small>
    </label>}
    {exploratory && <div className="exploration-login">
      <div className="exploration-login-head"><strong>自动登录 <span className="field-helper">必填</span></strong>
        <p>探索测试必须填写测试账号和密码；开始前若发现登录页会尝试填入并登录。凭据仅用于本次自动登录，不写入测试报告。</p>
      </div>
      <div className="stability-options">
        <label className="field">账号<span className="field-helper">必填</span><input aria-label="自动登录账号" type="text" autoComplete="off" required value={options.login?.username || ''} placeholder="测试账号 / 用户名 / 邮箱" onChange={event => setOptions(previous => ({ ...previous, login: { username: event.target.value, password: previous.login?.password || '' } }))}/></label>
        <label className="field">密码<span className="field-helper">必填</span><input aria-label="自动登录密码" type="password" autoComplete="off" required value={options.login?.password || ''} placeholder="测试账号密码" onChange={event => setOptions(previous => ({ ...previous, login: { username: previous.login?.username || '', password: event.target.value } }))}/></label>
      </div>
    </div>}
    <div className="stability-rule-row"><div><strong>业务规则（可选）</strong><p>{options.script ? <span aria-label="当前规则脚本">{options.script.name}</span> : '可导入 JSON 规则脚本，在探索过程中引导操作并检查业务断言。'}</p></div><button type="button" className="button" disabled={scriptBusy || !canUseScript} onClick={() => void change('import')}><FileCode2 size={14}/>导入规则脚本</button>{options.script && <button type="button" className="icon-button" disabled={scriptBusy} aria-label="移除规则脚本" onClick={() => void change('remove')}><X size={16}/></button>}</div>
    <div className="stability-script-picker"><label className="field">已保存脚本<select aria-label="已保存规则脚本" value={selectedId} disabled={scriptBusy || !savedScripts.length} onChange={event => setSelectedId(event.target.value)}><option value="">{savedScripts.length ? '选择要应用的规则脚本' : '暂无已保存脚本，请先导入'}</option>{savedScripts.map(script => <option key={script.id} value={script.id}>{script.name} · 来源 {script.packageName} · {time(script.importedAt)}</option>)}</select></label><button type="button" className="button" disabled={scriptBusy || !selectedId || !canUseScript} onClick={() => void change('apply')}>应用脚本</button></div>
    <p className="stability-script-hint">可选择其他应用或之前导入的脚本。应用后将其设为当前应用的默认脚本。</p>
  </>;
}
