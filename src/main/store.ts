import fs from 'node:fs';
import path from 'node:path';
import { safeStorage } from 'electron';
import { defaultSettings, emptyProject, validateProject, validateSettings } from './domain';
import { writeReports, cleanOrphanReports } from './reports';
import { createHash } from 'node:crypto';
import { decryptCredential } from './credentials';
import { atomicWrite } from './atomic-write';
import { inferModelProvider } from '../shared/model-config';
import type { Project, Settings, Run } from '../shared/types';

export class Store {
  project: Project = structuredClone(emptyProject);
  settings: Settings = structuredClone(defaultSettings);
  runs: Run[] = [];
  pendingRunIds: string[] = [];
  credentialWarnings: string[] = [];
  modelMigration?: string;
  private legacyModelSettings = false;
  promptPath: string;
  constructor(public dataPath: string, promptSource: string) {
    fs.mkdirSync(dataPath, { recursive: true });
    this.promptPath = path.join(dataPath, 'prompts', 'test-cases.md');
    fs.mkdirSync(path.dirname(this.promptPath), { recursive: true });
    if (!fs.existsSync(this.promptPath)) fs.copyFileSync(promptSource, this.promptPath);
    else {
      const hash = createHash('sha256').update(fs.readFileSync(this.promptPath, 'utf8').replace(/\r\n/g, '\n').trim()).digest('hex');
      // Upgrade unchanged built-in prompts only; user-maintained Markdown stays intact.
      if (['4c3b84da0c89e7f61db4e1b5834f82722455b6afc7dbc6c1296d0d9a453be7a0', 'bf114ff5b5a8fb8503f8c73ca57c0a79d75301ce331e38ca9fe9f25a845db881'].includes(hash)) fs.copyFileSync(promptSource, this.promptPath);
    }
    const file = path.join(dataPath, 'workspace.json');
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.project = validateProject(data.project);
      this.runs = data.runs || [];
      this.pendingRunIds = data.pendingRunIds || [];
      for (const run of this.runs) if (run.status === 'running') {
        run.status = 'cancelled'; run.finishedAt = new Date().toISOString(); run.error = '上次运行因程序退出而中断。';
        for (const result of run.results) if (['running', 'pending'].includes(result.status)) result.status = result.status === 'running' ? 'cancelled' : 'skipped';
        if (/^[a-f\d-]{36}$/i.test(run.id)) {
          for (const result of run.results) {
            const directory = path.join(dataPath, 'reports', run.id, createHash('sha256').update(result.deviceId).digest('hex').slice(0, 16));
            const report = path.join(directory, 'report', `case-${result.id}.html`);
            if (fs.existsSync(report)) result.report = report;
          }
          writeReports(dataPath, run);
          const databaseFile = path.join(dataPath, 'database.json');
          if (fs.existsSync(databaseFile) && JSON.parse(fs.readFileSync(databaseFile, 'utf8')).enabled) this.pendingRunIds = Array.from(new Set([...this.pendingRunIds, run.id]));
        }
      }
    }
    const settingsFile = path.join(dataPath, 'settings.json');
    if (fs.existsSync(settingsFile)) {
      const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      let configured = settings.model;
      let legacyFamily = configured?.legacyFamily;
      if (!configured) {
        this.legacyModelSettings = true;
        const text = settings.text;
        const vision = settings.vision;
        configured = vision?.model?.trim() && vision.baseUrl ? vision : text || defaultSettings.model;
        legacyFamily = configured.family;
        if (text && vision) {
          const service = (value: string) => value?.trim().replace(/\/$/, '').replace(/\/chat\/completions$/, '');
          const sameModel = service(text.baseUrl) === service(vision.baseUrl) && text.model?.trim() === vision.model?.trim();
          if (sameModel && !configured.encryptedKey && !configured.apiKey) configured = text;
          if (!sameModel) {
            this.modelMigration = `已读取旧版${configured === vision ? '执行' : '生成'}模型 ${configured.model}。保存配置时将备份旧版设置。`;
          }
        }
      }
      const credential = decryptCredential(configured.encryptedKey, settingsFile, '模型 API Key');
      if (credential.warning) this.credentialWarnings.push(credential.warning);
      this.settings = validateSettings({ ...settings, model: {
        ...configured, legacyFamily, provider: configured.provider || inferModelProvider(configured.baseUrl),
        apiKey: configured.encryptedKey ? credential.value : configured.apiKey || ''
      } });
    }
    this.save();
    cleanOrphanReports(dataPath, this.runs);
  }
  atomic(name: string, content: string) {
    atomicWrite(path.join(this.dataPath, name), content);
  }
  save() { this.atomic('workspace.json', JSON.stringify({ project: this.project, runs: this.runs, pendingRunIds: this.pendingRunIds }, null, 2)); }
  saveSettings(settings: Settings) {
    const validated = validateSettings(settings);
    const { apiKey, ...model } = validated.model;
    if (apiKey && !safeStorage.isEncryptionAvailable()) throw new Error('macOS 钥匙串加密不可用，无法保存 API Key。');
    const encryptedKey = apiKey ? safeStorage.encryptString(apiKey).toString('base64') : '';
    if (this.legacyModelSettings) {
      const file = path.join(this.dataPath, 'settings.json');
      try { fs.copyFileSync(file, file + '.legacy-models-backup', fs.constants.COPYFILE_EXCL); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
    }
    this.atomic('settings.json', JSON.stringify({ ...validated, model: { ...model, encryptedKey } }, null, 2));
    this.settings = validated;
    this.legacyModelSettings = false;
    this.modelMigration = undefined;
    this.credentialWarnings = [];
    return validated;
  }
  prompt() { return fs.readFileSync(this.promptPath, 'utf8'); }
}
