import type { AuthHeader, SecurityConfig, SecurityFinding, ZapScanInput } from '../shared/types';
import { validateAuthHeaders } from '../shared/zap-auth';
import { validateBundleId } from './apps';
import { validateSimulatorId } from './ios';

export function zapTarget(input: ZapScanInput) {
  if (!input) throw new Error('请选择已启动的 iOS Simulator。');
  validateSimulatorId(input.deviceId);
  validateBundleId(input.packageName);
  if (typeof input.targetUrl !== 'string' || input.targetUrl.length > 4096 || /[\s\\\x00-\x1f]/.test(input.targetUrl)) throw new Error('请填写完整的应用接口地址。');
  let url: URL;
  try { url = new URL(input.targetUrl); } catch { throw new Error('请填写完整的应用接口地址。'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) throw new Error('应用接口地址须为 HTTP/HTTPS，凭据请通过 Header 传入。');
  const headers = validateAuthHeaders(input.headers);
  if (headers.length && !allowsCredentials(url)) throw new Error('含鉴权 Header 的目标须使用 HTTPS 或本机回环地址。');
  return { url, headers };
}
export const allowsCredentials = (url: URL) => url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

async function probe(method: 'HEAD' | 'OPTIONS', url: URL, headers: AuthHeader[], config: SecurityConfig, signal: AbortSignal, fetcher: typeof fetch) {
  const lines = [method + ' ' + url.href + ' HTTP/1.1', 'Host: ' + url.host, ...headers.map(header => header.key + ': ' + header.value), '', ''];
  const timeout = AbortSignal.timeout(30000);
  try {
    const response = await fetcher(config.baseUrl + '/JSON/core/action/sendRequest/', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, timeout]),
      headers: { 'X-ZAP-API-Key': config.apiKey, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ request: lines.join('\r\n'), followRedirects: 'false' })
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new ProbeError('ZAP 请求失败（HTTP ' + response.status + '），请检查 ZAP 连接配置、运行模式和目标连通性。');
    }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2 * 1024 ** 2) { await reader.cancel(); throw new ProbeError('ZAP 返回的数据超过 2 MB。'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const header = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))?.sendRequest?.[0]?.responseHeader;
    if (typeof header !== 'string') throw new ProbeError('ZAP 未返回目标响应，请检查服务模式和目标接口地址。');
    const [statusLine, ...fields] = header.split(/\r?\n/);
    const status = Number(/^HTTP\/[\d.]+\s+([1-5]\d\d)\b/.exec(statusLine)?.[1]);
    if (!status) throw new ProbeError('ZAP 返回的 HTTP 响应无效。');
    const result = new Headers();
    for (const field of fields) {
      const colon = field.indexOf(':');
      if (colon > 0) result.append(field.slice(0, colon), field.slice(colon + 1).trim());
    }
    return { status, fields: result };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ProbeError) throw error;
    throw new Error(timeout.aborted ? 'ZAP 请求超过 30 秒。' : '读取 ZAP 响应失败，请检查服务连接。');
  }
}
class ProbeError extends Error {}

export async function checkZapEndpoint(config: SecurityConfig, target: ReturnType<typeof zapTarget>, signal: AbortSignal, progress: (line: string) => void, fetcher: typeof fetch) {
  const { url, headers } = target;
  const findings: SecurityFinding[] = [];
  function finding(id: string, severity: SecurityFinding['severity'], title: string, detail: string, evidence: string) {
    findings.push({ id, severity, title, description: detail, evidence: [evidence], category: 'HTTP 配置', references: [] });
  }
  progress('ZAP 正在发送 HEAD 请求，检查接口响应头。');
  const head = await probe('HEAD', url, headers, config, signal, fetcher);
  if (head.status === 401 || head.status === 403) throw new Error('目标拒绝访问（HTTP ' + head.status + '），请检查目标鉴权 Header 和账号权限。');
  const headOk = head.status >= 200 && head.status < 300;
  if (!headOk && head.status !== 405 && head.status !== 501) throw new Error('目标返回 HTTP ' + head.status + '。请填写可直接访问的接口地址。');
  if (url.protocol === 'http:') finding('http-cleartext', 'warning', '接口使用明文 HTTP', '为接口启用 HTTPS。', '目标协议为 HTTP');
  if (headOk) {
    if (url.protocol === 'https:' && !/\bmax-age\s*=\s*"?[1-9]\d*"?\b/i.test(head.fields.get('strict-transport-security') || '')) finding('hsts', 'low', '缺少有效的 HSTS 配置', '对浏览器或 WebView 访问的 HTTPS 域名，确认是否需要启用严格传输安全策略。', 'HEAD 响应未提供正数 max-age');
    if (head.fields.get('x-content-type-options')?.toLowerCase() !== 'nosniff') finding('nosniff', 'low', '未声明 nosniff', '检查接口是否需要禁止浏览器推断内容类型。', 'HEAD 响应缺少有效的 X-Content-Type-Options');
  } else finding('head-unavailable', 'unknown', '接口未提供 HEAD 响应', '此接口的响应头检查未完成。', 'HEAD HTTP ' + head.status);
  progress('HEAD HTTP ' + head.status + '。ZAP 正在发送 OPTIONS 请求，核对允许的 HTTP 方法。');
  const options = await probe('OPTIONS', url, headers, config, signal, fetcher);
  if (options.status < 200 || options.status >= 300 || !options.fields.has('allow')) {
    finding('options-unavailable', 'unknown', '接口未声明允许的方法', '请结合服务端路由配置确认。', 'OPTIONS HTTP ' + options.status);
  } else if (options.fields.get('allow')!.split(',').some(method => method.trim().toUpperCase() === 'TRACE')) {
    finding('trace-advertised', 'low', '接口声明支持 TRACE', '请确认业务是否需要此方法。', 'OPTIONS Allow 包含 TRACE');
  }
  progress('OPTIONS HTTP ' + options.status + '。接口配置检查结束。');
  return findings;
}
