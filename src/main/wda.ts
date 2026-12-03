export function validateWdaAddress(address: string): string {
  let url: URL;
  try { url = new URL(address.includes('://') ? address : `http://${address}`); }
  catch { throw new Error('请输入 WDA 地址，例如 http://127.0.0.1:8100。'); }
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw new Error('仅支持当前 Mac 上的 WDA HTTP(S) 地址，不支持远程设备。');
  }
  if (!url.port) throw new Error('请填写 WDA 端口，例如 8100。');
  // Normalize equivalent loopback names so one endpoint cannot be assigned twice.
  url.hostname = '127.0.0.1';
  return url.toString().replace(/\/+$/, '');
}

export class WdaClient {
  sessionId?: string;
  constructor(public baseUrl: string, private signal?: AbortSignal, private timeout = 15000) {}
  async request<T = any>(route: string, method = 'GET', body?: unknown, timeout = this.timeout): Promise<T> {
    const deadline = AbortSignal.timeout(timeout);
    const signal = this.signal ? AbortSignal.any([this.signal, deadline]) : deadline;
    const response = await fetch(this.baseUrl.replace(/\/$/, '') + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal });
    const result = await response.json() as any;
    if (!response.ok || result.value?.error || result.status && result.status !== 0) throw new Error(`WDA：${result.value?.message || result.value?.error || response.statusText}`);
    return result.value as T;
  }
  async connect(bundleId?: string) {
    const value = await this.request<{ sessionId: string }>('/session', 'POST', { capabilities: { alwaysMatch: { ...(bundleId ? { bundleId } : {}), shouldWaitForQuiescence: false } } });
    if (!value?.sessionId) throw new Error('WDA 未返回有效的 sessionId。');
    this.sessionId = value.sessionId;
    return this;
  }
  session<T = any>(route: string, method = 'GET', body?: unknown, timeout?: number) {
    if (!this.sessionId) throw new Error('WDA 会话尚未建立。');
    return this.request<T>(`/session/${encodeURIComponent(this.sessionId)}${route}`, method, body, timeout);
  }
  async destroy() {
    if (!this.sessionId) return;
    const id = this.sessionId; this.sessionId = undefined;
    // Cleanup must still run after the task's cancellation signal fires.
    await new WdaClient(this.baseUrl, undefined, 5000).request(`/session/${encodeURIComponent(id)}`, 'DELETE');
  }
  async screenshot() {
    const value = await this.request<string>('/screenshot');
    const image = Buffer.from(value, 'base64');
    if (image.length < 24 || image.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('WDA 未返回有效 PNG 截图。');
    return image;
  }
}
