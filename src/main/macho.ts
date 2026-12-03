export interface MachOSlice { architecture: string; platform: number | undefined }

export function machoSliceRanges(buffer: Buffer): (MachOSlice & { offset: number; length: number })[] {
  const slices: (MachOSlice & { offset: number; length: number })[] = [];
  const parse = (offset: number, length: number) => {
    if (offset < 0 || length < 28 || offset + length > buffer.length) throw new Error('Mach-O 二进制大小无效。');
    const magic = buffer.readUInt32LE(offset), is64 = magic === 0xfeedfacf;
    if (!is64 && magic !== 0xfeedface) throw new Error('不支持的 Mach-O 格式。');
    const cpu = buffer.readUInt32LE(offset + 4);
    const architecture = ({ [0x0100000c]: 'arm64', [0x01000007]: 'x86_64', [12]: 'arm', [7]: 'i386' } as Record<number, string>)[cpu] || `cpu-${cpu}`;
    const commands = buffer.readUInt32LE(offset + 16), commandBytes = buffer.readUInt32LE(offset + 20);
    const headerSize = is64 ? 32 : 28, end = offset + headerSize + commandBytes;
    if (end > offset + length || commands > 10000) throw new Error('Mach-O 加载命令无效。');
    let position = offset + headerSize, platform: number | undefined;
    for (let index = 0; index < commands; index++) {
      if (position + 8 > end) throw new Error('Mach-O 加载命令已截断。');
      const command = buffer.readUInt32LE(position), size = buffer.readUInt32LE(position + 4);
      if (size < 8 || position + size > end) throw new Error('Mach-O 加载命令大小无效。');
      if (command === 0x32) { if (size < 24) throw new Error('LC_BUILD_VERSION 无效。'); platform = buffer.readUInt32LE(position + 8); }
      // Legacy Intel iOS slices are Simulator builds; legacy ARM slices are device builds.
      else if (command === 0x25 && platform === undefined) platform = architecture === 'x86_64' || architecture === 'i386' ? 7 : 2;
      position += size;
    }
    slices.push({ architecture, platform, offset, length });
  };
  if (buffer.length < 4) throw new Error('应用可执行文件已截断。');
  const magic = buffer.readUInt32BE(0);
  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    if (buffer.length < 8) throw new Error('Fat Mach-O 已截断。');
    const count = buffer.readUInt32BE(4), wide = magic === 0xcafebabf, recordSize = wide ? 32 : 20;
    if (!count || count > 100 || 8 + count * recordSize > buffer.length) throw new Error('Fat Mach-O 架构表无效。');
    for (let i = 0; i < count; i++) {
      const entry = 8 + i * recordSize;
      const offset = wide ? Number(buffer.readBigUInt64BE(entry + 8)) : buffer.readUInt32BE(entry + 8);
      const length = wide ? Number(buffer.readBigUInt64BE(entry + 16)) : buffer.readUInt32BE(entry + 12);
      if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)) throw new Error('Fat Mach-O 偏移量无效。');
      parse(offset, length);
    }
  } else parse(0, buffer.length);
  return slices;
}

export function machoSlices(buffer: Buffer): MachOSlice[] {
  return machoSliceRanges(buffer).map(({ architecture, platform }) => ({ architecture, platform }));
}
export function validateSimulatorBinary(buffer: Buffer, architecture: string) {
  const slice = machoSlices(buffer).find(item => item.architecture === architecture);
  if (!slice || slice.platform !== 7) throw new Error(`${architecture} 二进制不是 iOS Simulator 平台构建。仅有相同 CPU 架构不足以运行真机 .app。`);
}
