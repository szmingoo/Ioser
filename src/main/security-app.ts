import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { inspectApp } from './apps';
import { command, requireMac } from './native';
import type { SecurityApp } from '../shared/types';

export const securityScopeNotes = [
  '扫描对象为 iOS Simulator .app；结果仅适用于本次构建，不代表真机或 App Store 发布包的安全结论。',
  '检查 Info.plist、隐私权限、ATS、Mach-O 防护、内嵌库与疑似敏感信息。没有源代码的规则、运行时网络、Keychain 与动态行为未检测。',
  'Simulator 的签名、描述文件与二进制加密不同于发布包；相关结果标为待确认，原始 MobSF 级别保留在证据及原始报告中。',
  '多架构包完整送检，但 MobSF 部分 Mach-O 检查只分析默认切片；不宣称所有架构均已覆盖。',
];
const maxBytes = 1024 ** 3, maxEntries = 100000;
const within = (root: string, file: string) => { const relative = path.relative(root, file); return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep); };

// Resolve only links that stay inside the selected application. Materialize internal framework
// links for MobSF, whose extractor intentionally skips symlinks. Never upload outside files.
export async function walkSecurityApp(
  appPath: string, destination?: string, signal?: AbortSignal,
  file?: (relativePath: string, canonicalPath: string, size: number) => Promise<void>
) {
  const root = await fs.promises.realpath(appPath); let size = 0, entries = 0;
  async function visit(source: string, relative: string, target: string | undefined, parents: Set<string>) {
    signal?.throwIfAborted();
    const real = await fs.promises.realpath(source);
    if (!within(root, real)) throw new Error('应用含有指向 .app 目录外的符号链接，无法安全封装。');
    if (++entries > maxEntries) throw new Error('应用文件条目超过 100000，无法扫描。');
    const stat = await fs.promises.stat(real);
    if (stat.isDirectory()) {
      if (parents.has(real)) throw new Error('应用含有循环符号链接，无法封装。');
      const next = new Set(parents); next.add(real);
      if (target) await fs.promises.mkdir(target, { recursive: true });
      for (const name of (await fs.promises.readdir(real)).sort()) {
        await visit(path.join(real, name), relative ? relative + '/' + name : name, target ? path.join(target, name) : undefined, next);
      }
    } else if (stat.isFile()) {
      size += stat.size;
      if (size > maxBytes) throw new Error('请选择展开后不超过 1 GB 的 Simulator .app。');
      await file?.(relative, real, stat.size);
      if (target) {
        let copied = 0;
        const stream = fs.createReadStream(real);
        stream.on('data', chunk => { copied += chunk.length; if (size - stat.size + copied > maxBytes || copied > stat.size) stream.destroy(new Error('应用在封装时发生变化或超过 1 GB，请重新选择。')); });
        await pipeline(stream, fs.createWriteStream(target, { flags: 'wx' }), { signal });
        if (copied !== stat.size) throw new Error('应用在封装时发生变化，请重新选择。');
        await fs.promises.chmod(target, stat.mode & 0o777);
      }
    } else throw new Error('应用含有非常规文件，无法扫描。');
  }
  await visit(root, '', destination, new Set());
  return size;
}

export async function inspectSecurityApp(file: string, signal?: AbortSignal) {
  requireMac();
  if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.app' || !fs.statSync(file).isDirectory()) throw new Error('请选择 Simulator 版 .app 应用目录。');
  // Check expanded size before inspectApp reads the Mach-O executable.
  const size = await walkSecurityApp(file, undefined, signal);
  signal?.throwIfAborted();
  const app = await inspectApp(file, false);
  return { app, size };
}

export async function prepareSecurityApp(file: string, folder: string, selected: SecurityApp, signal: AbortSignal) {
  const staging = path.join(folder, 'input'), payload = path.join(staging, 'Payload');
  await fs.promises.mkdir(payload, { recursive: true });
  // MobSF's Payload scanner recognizes the lowercase .app suffix.
  const copy = path.join(payload, path.basename(selected.name, path.extname(selected.name)) + '.app');
  await walkSecurityApp(file, copy, signal);
  const app = await inspectApp(copy, false); signal.throwIfAborted();
  if (app.bundleId !== selected.bundleId || app.architectures.join(',') !== selected.architectures.join(',')) throw new Error('应用标识或架构在选择后发生变化，请重新选择。');
  const archive = path.join(staging, 'input.ipa');
  await command('/usr/bin/ditto', ['-c', '-k', '--keepParent', '--norsrc', '--noextattr', payload, archive], 120000, signal);
  signal.throwIfAborted();
  const stat = await fs.promises.stat(archive);
  if (stat.size > maxBytes) throw new Error('封装后文件超过 1 GB，无法上传。');
  return archive;
}

export function removeSecurityInput(folder: string) {
  const target = path.resolve(folder, 'input'), root = path.resolve(folder);
  if (!within(root, target) || target === root) throw new Error('临时扫描目录无效。');
  fs.rmSync(target, { recursive: true, force: true });
}
