import { execFile } from 'node:child_process';

export function requireMac() {
  if (process.platform !== 'darwin') throw new Error('iOS Simulator 需要 macOS 与完整 Xcode；当前系统可预览界面，不能运行模拟器。');
}

export function command(file: string, args: string[], timeout = 15000, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => execFile(file, args, { timeout, signal, env: { ...process.env, LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
    if (!error) resolve(stdout);
    else if (signal?.aborted) reject(new Error('操作已取消。'));
    else if (error.killed) reject(new Error(`操作超时（${timeout / 1000} 秒）：${file} ${args.slice(0, 3).join(' ')}`));
    else reject(Object.assign(new Error((stderr || error.message).trim()), { cause: error, stdout }));
  }));
}

export function xcrun(args: string[], timeout = 15000, signal?: AbortSignal) {
  requireMac();
  return command('/usr/bin/xcrun', args, timeout, signal);
}
