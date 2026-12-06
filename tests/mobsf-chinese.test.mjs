import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `mobsf-chinese-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'mobsf-chinese.mjs');
await build({ entryPoints: ['src/shared/mobsf-chinese.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm' });
const { chineseMobSF } = await import(pathToFileURL(bundle).href);

const finding = (overrides = {}) => ({
  id: 'test', category: '代码安全', severity: 'warning',
  title: 'English title', description: 'This is an English description.',
  evidence: [], references: [], ...overrides
});

test('ATS 英文项输出中文标题、说明、原文翻译与证据标签', () => {
  const zh = chineseMobSF(finding({
    category: 'ATS 网络配置',
    title: 'App Transport Security (ATS) is insecurely configured',
    description: 'NSAllowsArbitraryLoads is set to true.',
    evidence: ['NSAllowsArbitraryLoads', 'http://example.com'],
    references: ['CWE-319', 'app_transport_security']
  }));
  assert.equal(zh.title, '检测到 App Transport Security 例外或明文通信配置');
  assert.match(zh.summary, /发布构建/);
  assert.match(zh.original, /明文通信/);
  assert.match(zh.rawOriginal, /NSAllowsArbitraryLoads/);
  assert.deepEqual(zh.evidence, ['涉及的配置项或域名：', '  · NSAllowsArbitraryLoads', '  · http://example.com']);
  assert.deepEqual(zh.references, ['CWE 参考：CWE-319', 'MobSF 规则：App Transport Security 例外配置']);
});

test('Mach-O 检查项的中文标题与参考标识可读', () => {
  const zh = chineseMobSF(finding({
    category: 'Mach-O 防护', title: 'nx', description: '',
    evidence: ['主程序', 'NX protection is disabled'], references: ['nx', 'MASVS-CODE-1']
  }));
  assert.equal(zh.title, 'Mach-O 二进制防护需要复核');
  assert.match(zh.summary, /Simulator/);
  assert.deepEqual(zh.evidence, ['检查对象与说明：', '  · 主程序', '  · NX protection is disabled']);
  assert.deepEqual(zh.references, ['MobSF 规则：缺少不可执行内存保护', 'MASVS 参考：MASVS-CODE-1']);
});

test('已是中文且无需解释的发现不产生翻译详情', () => {
  assert.equal(chineseMobSF(finding({ title: '证书有效期检查', description: '证书仍在有效期内。' })), undefined);
});

test('未知英文项仍有中文概述', () => {
  const zh = chineseMobSF(finding({ title: 'Unexpected finding', description: 'Some unusual behavior was observed by the scanner.' }));
  assert.match(zh.summary, /代码安全/);
  assert.equal(zh.original, zh.summary);
  assert.match(zh.rawOriginal, /Unexpected finding/);
});
