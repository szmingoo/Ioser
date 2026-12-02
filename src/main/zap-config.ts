import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { decryptCredential } from './credentials';
import { validateZapConfig } from './zap-client';
import { atomicWrite } from './atomic-write';
import type { SecurityConfig } from '../shared/types';

export class ZapConfiguration {
  value: SecurityConfig = { baseUrl: 'http://127.0.0.1:18082', apiKey: '' };
  warning?: string;
  private directory: string;
  constructor(dataPath: string) {
    this.directory = path.join(dataPath, 'security'); fs.mkdirSync(this.directory, { recursive: true });
    const file = path.join(this.directory, 'zap-config.json');
    try {
      if (fs.existsSync(file)) {
        const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
        const secret = decryptCredential(saved.encryptedKey, file, 'ZAP API Key');
        this.value = validateZapConfig({ baseUrl: saved.baseUrl, apiKey: secret.value }, false); this.warning = secret.warning;
      } else this.importProvision();
    } catch { this.warning = 'ZAP 配置无法读取，请在“项目设置 → ZAP 连接配置”重新保存；原文件已保留。'; }
  }

  importProvision() {
    if (fs.existsSync(path.join(this.directory, 'zap-config.json'))) return;
    const file = path.join(this.directory, '..', 'zap-service.env');
    if (!fs.existsSync(file)) return;
    try { const key = fs.readFileSync(file, 'utf8').match(/^IOSER_ZAP_API_KEY=([a-f\d]{64})\s*$/m)?.[1]; if (!key) throw new Error(); this.save({ ...this.value, apiKey: key }); }
    catch { this.warning = '本机 ZAP 凭据未能导入，请在项目设置中检查连接配置。'; }
  }
  save(input: SecurityConfig) {
    const value = validateZapConfig(input);
    this.write('zap-config.json', { baseUrl: value.baseUrl, encryptedKey: this.encrypt(value.apiKey) });
    this.value = value; this.warning = undefined; return structuredClone(value);
  }
  secrets() { return [this.value.apiKey]; }
  private encrypt(value: string) { if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存 ZAP 凭据。'); return safeStorage.encryptString(value).toString('base64'); }
  private write(name: string, value: unknown) { atomicWrite(path.join(this.directory, name), JSON.stringify(value)); }
}
