import type { SecurityConfig } from '../shared/types';

export function validateZapConfig(input: SecurityConfig, requireKey = true): SecurityConfig {
  if (!input || typeof input.apiKey !== 'string' || typeof input.baseUrl !== 'string' || input.baseUrl.length > 4096) throw new Error('ZAP 连接配置无效。');
  let url: URL;
  try { url = new URL(input.baseUrl.trim()); } catch { throw new Error('请填写完整的 ZAP 服务地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('ZAP 服务地址仅支持 HTTP/HTTPS，不能包含账号、查询参数或片段。');
  const apiKey = input.apiKey.trim();
  if ((requireKey && !apiKey) || apiKey.length > 4096 || /[^\x20-\x7E]/.test(apiKey)) throw new Error('请填写有效的 ZAP API Key。');
  return { baseUrl: url.toString().replace(/\/+$/, ''), apiKey };
}

export async function testZapConnection(input: SecurityConfig) {
  const { baseUrl, apiKey } = validateZapConfig(input);
  try {
    const response = await fetch(`${baseUrl}/JSON/core/view/version/`, {
      headers: { 'X-ZAP-API-Key': apiKey },
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`ZAP 版本检查失败（HTTP ${response.status}）。`);
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('ZAP 未返回版本信息。');
    let total = 0;
    const chunks: Uint8Array[] = [];
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > 4096) { await reader.cancel(); throw new Error('ZAP 版本响应过大。'); }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    const result = JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
    if (typeof result?.version !== 'string' || !/^\d+(?:\.\d+){1,3}(?:[-+.]\w+)*$/.test(result.version)) throw new Error('ZAP 版本响应无效。');
    return `ZAP ${result.version} 服务可访问。此检查仅验证版本接口。`;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('ZAP ')) throw error;
    throw new Error('无法读取 ZAP 版本，请检查服务是否已启动以及地址是否正确。');
  }
}
