import type { AuthHeader } from './types';

export function validateAuthHeaders(headers: AuthHeader[]): AuthHeader[] {
  if (!Array.isArray(headers) || headers.length > 20) throw new Error('最多可填写 20 个鉴权 Header。');
  const names = new Set<string>();
  return headers.map(row => {
    if (typeof row?.key !== 'string' || typeof row.value !== 'string') throw new Error('请填写 Header 键和值。');
    const key = row.key.trim(), value = row.value.trim(), name = key.toLowerCase();
    if (!/^[A-Za-z0-9!#$%&'*+.^_|~-]{1,128}$/.test(key) || !value || row.value.length > 8192 || /[^\x20-\x7e]/.test(row.value)) throw new Error('Header 需要有效的名称和单行可打印 ASCII 值。');
    if (/^(host|content-length|connection|transfer-encoding|upgrade|trailer|te|expect|x-zap-api-key|x-http-method(?:-override)?|x-method-override|proxy-.*)$/i.test(key)) throw new Error('该 Header 用于控制请求，不能作为目标鉴权 Header。');
    if (names.has(name)) throw new Error('鉴权 Header 名称重复。');
    names.add(name);
    return { key, value };
  });
}

export function parseAuthFile(content: string): AuthHeader[] {
  let auth;
  try { auth = JSON.parse(content.replace(/^\uFEFF/, '')); } catch { throw new Error('凭据文件必须是有效的 UTF-8 JSON。'); }
  if (!auth || typeof auth !== 'object' || Array.isArray(auth)) throw new Error('凭据文件需要包含 username 和 password，或 headers 列表。');
  const headers = validateAuthHeaders(auth.headers === undefined ? [] : auth.headers);
  if ('username' in auth || 'password' in auth) {
    if (typeof auth.username !== 'string' || !auth.username || /[:\x00-\x1f\x7f]/.test(auth.username) ||
        typeof auth.password !== 'string' || !auth.password || /[\x00-\x1f\x7f]/.test(auth.password)) throw new Error('HTTP Basic 凭据需要有效的 username 和 password。');
    const bytes = new TextEncoder().encode(auth.username + ':' + auth.password);
    if (bytes.length > 6000) throw new Error('HTTP Basic 凭据过长。');
    headers.push({ key: 'Authorization', value: 'Basic ' + btoa(String.fromCharCode(...bytes)) });
  }
  if (!headers.length) throw new Error('凭据文件中缺少账号密码或 Header。');
  return validateAuthHeaders(headers);
}
