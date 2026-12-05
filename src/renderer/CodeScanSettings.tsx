import { useEffect, useState } from 'react';
import { Container, Eye, EyeOff, GitBranch, Loader2, Plug, Save } from 'lucide-react';
import type { CodeScanEnvironment, GitLabState, OcrSettings } from '../shared/code-scan';
import { Modal } from './Modal';

const api = window.api;
export const scanError = (error: unknown) => String((error as Error)?.message || error).replace(/^Error invoking remote method '[^']+': Error: /, '');

function useAction() {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  async function attempt(name: string, task: () => Promise<string | void>) {
    setBusy(name); setError(''); setResult('');
    try { setResult(await task() || ''); }
    catch (error) { setError(scanError(error)); }
    finally { setBusy(''); }
  }
  return { busy, error, result, setError, attempt };
}

export function GitLabSettingsPage() {
  const [saved, setSaved] = useState<GitLabState>();
  const [baseUrl, setBaseUrl] = useState('');
  const [projects, setProjects] = useState('');
  const [allowTokenProjects, setAllowTokenProjects] = useState(false);
  const [token, setToken] = useState('');
  const [revealedToken, setRevealedToken] = useState('');
  const [show, setShow] = useState(false);
  const [clear, setClear] = useState(false);
  const { busy, error, result, setError, attempt } = useAction();

  function apply(state: GitLabState) {
    setSaved(state); setBaseUrl(state.baseUrl); setProjects(state.projects.join('\n'));
    setAllowTokenProjects(state.allowTokenProjects); setToken(''); setRevealedToken(''); setShow(false);
  }
  useEffect(() => {
    let live = true;
    void api.gitlabState().then(state => { if (live) apply(state); }).catch(error => { if (live) setError(scanError(error)); });
    return () => { live = false; };
  }, [setError]);
  const sameHost = Boolean(saved?.baseUrl && saved.baseUrl === baseUrl.trim().replace(/\/$/, ''));
  const input = { baseUrl, projects: projects.split(/[\r\n,]+/).map(value => value.trim()).filter(Boolean), allowTokenProjects, token: token || undefined };

  return <>
    <div className="page-heading"><div><h1>GitLab 配置</h1><p>配置代码审查、安全检查和性能检查可读取的仓库。</p></div></div>
    <section className="config-card security-settings-card">
      <header><GitBranch size={21}/><div><h2>GitLab 连接</h2></div></header>
      <fieldset disabled={!saved || Boolean(busy)} className="performance-fields code-settings-fields">
        <label className="field">GitLab 实例地址<input type="url" value={baseUrl} placeholder="https://gitlab.example.com"
          onChange={event => { setBaseUrl(event.target.value); setShow(false); setRevealedToken(''); }}/></label>
        <label className="field">访问令牌<div className="security-key">
          <input aria-label="GitLab 访问令牌" type={show ? 'text' : 'password'} autoComplete="new-password"
            value={token || (show && sameHost ? revealedToken : '')} placeholder={sameHost && saved?.hasToken ? '••••••••••••' : '填写 GitLab 访问令牌'}
            onChange={event => { setToken(event.target.value); setRevealedToken(''); }}/>
          <button className="icon-button" type="button" aria-label={show ? '隐藏 GitLab 访问令牌' : '显示 GitLab 访问令牌'}
            aria-pressed={show} disabled={!token && !(sameHost && saved?.hasToken)} onClick={() => {
              if (show) { setShow(false); setRevealedToken(''); }
              else if (token) setShow(true);
              else void attempt('reveal', async () => { setRevealedToken(await api.gitlabToken()); setShow(true); });
            }}>{show ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
        </div><small>已保存令牌留空沿用，默认暗文显示，点击右侧眼睛可明文查看。令牌需要读取 GitLab API 和仓库的权限，由 macOS 钥匙串加密保存。</small></label>
        <label className="field code-settings-wide">项目范围<textarea rows={4} placeholder={'group/project\ngroup/subgroup/*'} value={projects}
          onChange={event => setProjects(event.target.value)}/><small>每行填写一个项目路径或群组范围。</small></label>
        <label className="code-settings-check code-settings-wide"><input type="checkbox" checked={allowTokenProjects}
          onChange={event => setAllowTokenProjects(event.target.checked)}/>允许令牌可访问的项目</label>
      </fieldset>
      {(error || saved?.warning) && <div className="error-banner" role="alert">{error || saved?.warning}</div>}
      {result && <div className="connection-reply" role="status">{result}</div>}
      <footer className="security-connect-footer">
        <button className="button" disabled={!saved?.hasToken || Boolean(busy)} onClick={() => setClear(true)}>清除已存令牌</button>
        <div className="button-group">
          <button className="button" disabled={!saved || Boolean(busy)} onClick={() => void attempt('test', () => api.gitlabTest(input))}><Plug size={15}/>测试连接</button>
          <button className="button primary" disabled={!saved || Boolean(busy)} onClick={() => void attempt('save', async () => {
            apply(await api.gitlabSave(input)); return 'GitLab 配置已保存。';
          })}><Save size={15}/>保存配置</button>
        </div>
      </footer>
    </section>
    {clear && <Modal title="清除 GitLab 访问令牌" onClose={() => setClear(false)} footer={<>
      <button className="button" onClick={() => setClear(false)}>取消</button>
      <button className="button primary" onClick={() => { setClear(false); void attempt('clear', async () => { apply(await api.gitlabClearToken()); return 'GitLab 访问令牌已清除。'; }); }}>清除</button>
    </>}><p>清除后，需要重新配置令牌才能启动新的扫描。</p></Modal>}
  </>;
}

export function OcrSettingsPage({ configureModel }: { configureModel: () => void }) {
  const [config, setConfig] = useState<OcrSettings>();
  const [status, setStatus] = useState<CodeScanEnvironment>();
  const [contexts, setContexts] = useState<string[]>([]);
  const { busy, error, result, setError, attempt } = useAction();

  useEffect(() => {
    let live = true;
    void api.ocrState().then(value => { if (live) setConfig(value); }).catch(error => { if (live) setError(scanError(error)); });
    void api.codeScanEnvironment().then(value => { if (live) setStatus(value); }).catch(error => { if (live) setError(scanError(error)); });
    return () => { live = false; };
  }, [setError]);

  const location = config?.location;
  useEffect(() => {
    if (location !== 'remote') return;
    let live = true;
    void api.ocrContexts().then(list => { if (live) setContexts(list); }).catch(() => undefined);
    return () => { live = false; };
  }, [location]);
  useEffect(() => {
    if (!status?.deploying || busy) return;
    let live = true;
    const timer = window.setInterval(async () => {
      try {
        const next = await api.codeScanEnvironment();
        if (!live || next.deploying) return;
        const saved = await api.ocrState();
        if (live) { setConfig(saved); setStatus(next); }
      } catch (error) { if (live) setError(scanError(error)); }
    }, 4000);
    return () => { live = false; window.clearInterval(timer); };
  }, [status?.deploying, busy, setError]);

  async function apply(value: OcrSettings) {
    setConfig(value);
    setStatus(await api.codeScanEnvironment());
  }
  function update(change: Partial<OcrSettings>) { setConfig(current => current && { ...current, ...change }); }
  const disabled = !config || !!busy || status?.deploying;

  return <>
    <div className="page-heading"><div><h1>OCR 配置</h1><p>连接运行 Open Code Review 的 Docker。</p></div>
      {location === 'local' && <button className="button" disabled={disabled} onClick={() => config && void attempt('deploy', async () => {
        await apply(await api.codeScanDeploy(config)); return '本机 OCR 已就绪，部署信息已保存。';
      })}>{busy === 'deploy' ? <Loader2 className="spin" size={16}/> : <Container size={16}/>}部署 OCR</button>}
    </div>
    <section className="config-card security-settings-card">
      <header><Container size={21}/><div><h2>运行环境</h2></div></header>
      {config && <fieldset disabled={disabled} className="performance-fields code-settings-fields">
        <label className="field">部署位置<select value={config.location} onChange={event => update({ location: event.target.value === 'remote' ? 'remote' : 'local', image: '', modelBaseUrl: '' })}>
          <option value="local">本机 Docker</option><option value="remote">公司 Docker</option>
        </select></label>
        <label className="field">OCR 镜像<input value={config.image} placeholder="留空时自动识别兼容镜像" onChange={event => update({ image: event.target.value })}/></label>
        {config.location === 'remote' && <>
          <label className="field">Docker Context<input list="ocr-docker-contexts" value={config.context} placeholder="例如 company-docker" onChange={event => update({ context: event.target.value, sshHost: '' })}/>
            <datalist id="ocr-docker-contexts">{contexts.map(name => <option key={name} value={name}/>)}</datalist></label>
          <label className="field">SSH 地址<input value={config.sshHost} placeholder="ssh://user@docker.example.com" onChange={event => update({ sshHost: event.target.value, context: '' })}/><small>Docker Context 和 SSH 地址任选一项。</small></label>
        </>}
        <label className="field code-settings-wide">容器访问模型的地址（选填）<input type="url" value={config.modelBaseUrl} placeholder="默认使用已配置的文本模型地址"
          onChange={event => update({ modelBaseUrl: event.target.value })}/><small>填写同一个文本模型在 Docker 容器中可访问的地址。</small></label>
      </fieldset>}
      <div className="code-settings-details">
        <div><span>文本模型</span><strong>{status?.model || '待配置'}</strong><button className="text-link" onClick={configureModel}>模型配置</button></div>
        {status?.ocrModelUrl && <div><span>容器使用的模型地址</span><code>{status.ocrModelUrl}</code></div>}
        {status?.ocrImage && <div><span>已识别的 OCR 镜像</span><code>{status.ocrImage}</code></div>}
      </div>
      {(busy === 'deploy' || status?.deploying) && <p className="security-hint" role="status">正在准备本机 OCR 镜像。首次部署可能需要下载镜像。</p>}
      {(error || status?.ocrError) && <div className="error-banner" role="alert">{error || status?.ocrError}</div>}
      {result && <div className="connection-reply" role="status">{result}</div>}
      <footer className="security-connect-footer">
        <p>{location === 'remote' ? '公司 Docker 使用已构建的兼容 OCR 镜像及当前账号的 Docker 权限。' : '本机部署完成后，自动保存镜像和连接信息。'}</p>
        <div className="button-group">
          <button className="button" disabled={disabled} onClick={() => config && void attempt('test', () => api.ocrTest(config))}><Plug size={15}/>测试连接</button>
          <button className="button primary" disabled={disabled} onClick={() => config && void attempt('save', async () => {
            await apply(await api.ocrSave(config)); return 'OCR 配置已保存。';
          })}><Save size={15}/>保存配置</button>
        </div>
      </footer>
    </section>
  </>;
}
