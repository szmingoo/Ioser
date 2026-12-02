import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { decryptCredential } from './credentials';
import { atomicWrite } from './atomic-write';
import { validateSecurityConfig } from './security';
import type { SecurityConfig } from '../shared/types';

export class SecurityConfiguration {
  value: SecurityConfig = { baseUrl: 'http://127.0.0.1:18001', apiKey: '' };
  warning?: string;
  private file: string;
  constructor(dataPath: string) {
    this.file = path.join(dataPath, 'security', 'config.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    try {
    if (fs.existsSync(this.file)) {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const secret = decryptCredential(saved.encryptedKey, this.file, 'MobSF API Key');
      this.value = validateSecurityConfig({ baseUrl: saved.baseUrl, apiKey: secret.value }, false);
      this.warning = secret.warning;
    } else this.importProvision();
    } catch { this.warning = 'MobSF 连接配置无法读取，请在“项目设置 → MobSF 连接配置”重新保存；原配置文件已保留。'; }
  }
  importProvision() {
    // Users may deploy after opening Ioser. Retry on entering the page, without replacing
    // a saved service or a credential that failed decryption.
    if (fs.existsSync(this.file)) return;
    const provision = path.join(path.dirname(this.file), '..', 'mobsf-service.env');
    if (!fs.existsSync(provision)) return;
    try {
      const key = fs.readFileSync(provision, 'utf8').match(/^IOSER_MOBSF_API_KEY=([a-f\d]{64})\s*$/m)?.[1];
      if (!key) throw new Error('部署凭据格式无效。');
      this.save({ ...this.value, apiKey: key });
    } catch { this.warning = '本机 MobSF 连接凭据未能自动导入，请检查部署凭据或在“项目设置 → MobSF 连接配置”手动配置。'; }
  }
  save(input: SecurityConfig) {
    const value = validateSecurityConfig(input);
    if (!safeStorage.isEncryptionAvailable()) throw new Error('系统凭据加密不可用，无法保存 MobSF API Key。');
    const content = JSON.stringify({ baseUrl: value.baseUrl, encryptedKey: safeStorage.encryptString(value.apiKey).toString('base64') });
    atomicWrite(this.file, content);
    this.value = value; this.warning = undefined;
    return structuredClone(value);
  }
}
