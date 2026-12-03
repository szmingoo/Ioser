import { createHash } from 'node:crypto';
import { machoSliceRanges } from './macho';

export const functionPreviewBytes = 256;
const maxSymbolEntries = 1000000;
const maxCodeSymbols = 100000;
type CodeSection = { address: bigint; size: number; offset: number };
type FunctionBytes = { name: string; bytes: number; sha256: string; preview: Buffer };

function checkedRange(buffer: Buffer, offset: number, size: number) {
  if (offset < 0 || !Number.isSafeInteger(size) || size < 0 || offset + size > buffer.length) {
    throw new Error('Mach-O 符号或代码范围无效。');
  }
}

function startsFromTable(buffer: Buffer, offset: number, length: number, base: bigint) {
  checkedRange(buffer, offset, length);
  const starts: bigint[] = [];
  let address = base, delta = 0n, shift = 0n;
  for (const value of buffer.subarray(offset, offset + length)) {
    if (shift > 63n) throw new Error('Mach-O 函数起始地址无效。');
    delta |= BigInt(value & 0x7f) << shift;
    if (value & 0x80) { shift += 7n; continue; }
    if (delta === 0n) return starts;
    address += delta;
    starts.push(address);
    if (starts.length > maxSymbolEntries) throw new Error('Mach-O 函数条目过多。');
    shift = delta = 0n;
  }
  if (shift) throw new Error('Mach-O 函数起始地址已截断。');
  return starts;
}

function readFunctions(buffer: Buffer) {
  const sections = new Map<number, CodeSection>();
  let sectionIndex = 0;
  let textBase: bigint | undefined;
  let symtab: { symbols: number; count: number; strings: number; stringBytes: number } | undefined;
  let functionStarts: { offset: number; size: number } | undefined;
  const commandCount = buffer.readUInt32LE(16);
  for (let index = 0, cursor = 32; index < commandCount; index++) {
    const command = buffer.readUInt32LE(cursor), size = buffer.readUInt32LE(cursor + 4);
    if (command === 0x19) { // LC_SEGMENT_64
      if (size < 72) throw new Error('Mach-O 段已截断。');
      const sectionCount = buffer.readUInt32LE(cursor + 64);
      if (72 + 80 * sectionCount > size) throw new Error('Mach-O 节已截断。');
      if (buffer.toString('ascii', cursor + 8, cursor + 24).split('\0')[0] === '__TEXT') textBase = buffer.readBigUInt64LE(cursor + 24);
      for (let index = 0, at = cursor + 72; index < sectionCount; index++, at += 80) {
        sectionIndex++;
        if (buffer.toString('ascii', at, at + 16).split('\0')[0] !== '__text') continue;
        const section = { address: buffer.readBigUInt64LE(at + 32), size: Number(buffer.readBigUInt64LE(at + 40)), offset: buffer.readUInt32LE(at + 48) };
        checkedRange(buffer, section.offset, section.size);
        sections.set(sectionIndex, section);
      }
    } else if (command === 0x2) { // LC_SYMTAB
      if (size < 24) throw new Error('Mach-O 符号表已截断。');
      symtab = { symbols: buffer.readUInt32LE(cursor + 8), count: buffer.readUInt32LE(cursor + 12),
        strings: buffer.readUInt32LE(cursor + 16), stringBytes: buffer.readUInt32LE(cursor + 20) };
    } else if (command === 0x26) { // LC_FUNCTION_STARTS
      if (size < 16) throw new Error('Mach-O 函数地址表已截断。');
      functionStarts = { offset: buffer.readUInt32LE(cursor + 8), size: buffer.readUInt32LE(cursor + 12) };
    }
    cursor += size;
  }
  if (!symtab || !symtab.count || !sections.size) return { functions: [], incomplete: true };
  const { symbols, count, strings, stringBytes } = symtab;
  if (count > maxSymbolEntries) throw new Error('Mach-O 符号条目过多。');
  checkedRange(buffer, symbols, count * 16);
  checkedRange(buffer, strings, stringBytes);
  const starts = functionStarts && textBase !== undefined ? startsFromTable(buffer, functionStarts.offset, functionStarts.size, textBase) : [];
  const knownStarts = new Set(starts);
  const names = new Map<CodeSection, Map<bigint, Set<string>>>();
  for (let index = 0, at = symbols; index < count; index++, at += 16) {
    if ((buffer[at + 4] & 0xee) !== 0x0e) continue; // N_SECT, excluding debug records
    const section = sections.get(buffer[at + 5]);
    if (!section) continue;
    const address = buffer.readBigUInt64LE(at + 8), start = buffer.readUInt32LE(at);
    if (address < section.address || address >= section.address + BigInt(section.size) || start >= stringBytes) continue;
    if (knownStarts.size && !knownStarts.has(address)) continue;
    const nameStart = strings + start;
    const end = buffer.subarray(nameStart, Math.min(strings + stringBytes, nameStart + 4096)).indexOf(0);
    if (end < 1) continue;
    const name = buffer.toString('utf8', nameStart, nameStart + end);
    if (name.startsWith('L') || /[\x00-\x1F\x7F]/.test(name)) continue;
    const addresses = names.get(section) ?? new Map<bigint, Set<string>>();
    const labels = addresses.get(address) ?? new Set<string>();
    labels.add(name); addresses.set(address, labels); names.set(section, addresses);
  }
  const functions = new Map<string, FunctionBytes>();
  const duplicate = new Set<string>();
  let incomplete = !knownStarts.size;
  for (const [section, labels] of names) {
    const end = section.address + BigInt(section.size);
    const boundaries = (knownStarts.size ? starts.filter(address => address >= section.address && address < end) : [...labels.keys()])
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
    for (let index = 0; index < boundaries.length; index++) {
      const address = boundaries[index], next = boundaries[index + 1] ?? end;
      const group = labels.get(address);
      if (!group) { incomplete = true; continue; }
      const bytes = buffer.subarray(section.offset + Number(address - section.address), section.offset + Number(next - section.address));
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const preview = Buffer.from(bytes.subarray(0, functionPreviewBytes));
      for (const name of group) {
        if (functions.has(name)) { duplicate.add(name); continue; }
        if (!duplicate.has(name)) functions.set(name, { name, bytes: bytes.length, sha256, preview });
      }
      if (functions.size > maxCodeSymbols) throw new Error('Mach-O 可对比符号过多。');
    }
  }
  for (const name of duplicate) functions.delete(name);
  return { functions: [...functions.values()], incomplete: incomplete || !functions.size || duplicate.size > 0 };
}

export function readMachOFunctions(buffer: Buffer) {
  return machoSliceRanges(buffer).filter(slice => slice.platform === 7).map(({ architecture, offset, length }) => {
    const slice = buffer.subarray(offset, offset + length);
    return { architecture, ...(slice.readUInt32LE(0) === 0xfeedfacf
      ? readFunctions(slice)
      : { functions: [], incomplete: true }) };
  });
}
