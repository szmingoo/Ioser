import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

await fs.mkdir('.test-data', { recursive: true });
const directory = await fs.mkdtemp(path.resolve('.test-data', 'app-version-diff-'));
const entry = path.join(directory, 'app-version-diff.cjs');
await build({ entryPoints: ['src/main/app-version-diff.ts'], outfile: entry,
  bundle: true, packages: 'external', platform: 'node', format: 'cjs' });
const { AppVersionDiff } = (await import(pathToFileURL(entry).href)).default;

function macho(functions, { stripped = false, architecture = 'arm64', platform = 7 } = {}) {
  const sectionOffset = 32 + 24 + 152 + 24 + 16;
  const bytes = Buffer.from(functions.flatMap(([, code]) => code));
  const names = Buffer.from('\0' + functions.map(([name]) => name).join('\0') + '\0');
  const addresses = Buffer.from([sectionOffset % 128 + 128, Math.floor(sectionOffset / 128), ...functions.slice(0, -1).map(([, code]) => code.length), 0]);
  const startsOffset = sectionOffset + bytes.length;
  const symbolsOffset = startsOffset + addresses.length;
  const stringsOffset = symbolsOffset + (stripped ? 0 : functions.length * 16);
  const binary = Buffer.alloc(stringsOffset + names.length);
  binary.writeUInt32LE(0xfeedfacf, 0);
  binary.writeUInt32LE(architecture === 'arm64' ? 0x100000c : 0x1000007, 4);
  binary.writeUInt32LE(2, 12);
  binary.writeUInt32LE(4, 16);
  binary.writeUInt32LE(sectionOffset - 32, 20);
  binary.writeUInt32LE(0x32, 32);
  binary.writeUInt32LE(24, 36);
  binary.writeUInt32LE(platform, 40);
  const text = 56;
  binary.writeUInt32LE(0x19, text);
  binary.writeUInt32LE(152, text + 4);
  binary.write('__TEXT', text + 8);
  binary.writeBigUInt64LE(0x100000000n, text + 24);
  binary.writeUInt32LE(1, text + 64);
  const section = text + 72;
  binary.write('__text', section);
  binary.write('__TEXT', section + 16);
  binary.writeBigUInt64LE(0x100000000n + BigInt(sectionOffset), section + 32);
  binary.writeBigUInt64LE(BigInt(bytes.length), section + 40);
  binary.writeUInt32LE(sectionOffset, section + 48);
  const symtab = text + 152;
  binary.writeUInt32LE(0x2, symtab);
  binary.writeUInt32LE(24, symtab + 4);
  binary.writeUInt32LE(symbolsOffset, symtab + 8);
  binary.writeUInt32LE(stripped ? 0 : functions.length, symtab + 12);
  binary.writeUInt32LE(stringsOffset, symtab + 16);
  binary.writeUInt32LE(names.length, symtab + 20);
  binary.writeUInt32LE(0x26, symtab + 24);
  binary.writeUInt32LE(16, symtab + 28);
  binary.writeUInt32LE(startsOffset, symtab + 32);
  binary.writeUInt32LE(addresses.length, symtab + 36);
  let address = sectionOffset, stringIndex = 1;
  if (!stripped) functions.forEach(([name, code], index) => {
    const offset = symbolsOffset + index * 16;
    binary.writeUInt32LE(stringIndex, offset);
    binary[offset + 4] = 0x0f;
    binary[offset + 5] = 1;
    binary.writeBigUInt64LE(0x100000000n + BigInt(address), offset + 8);
    address += code.length;
    stringIndex += Buffer.byteLength(name) + 1;
  });
  bytes.copy(binary, sectionOffset);
  addresses.copy(binary, startsOffset);
  names.copy(binary, stringsOffset);
  return binary;
}

function fat(...slices) {
  const header = Buffer.alloc(8 + 20 * slices.length);
  header.writeUInt32BE(0xcafebabe);
  header.writeUInt32BE(slices.length, 4);
  let offset = header.length;
  slices.forEach((slice, index) => {
    const record = 8 + index * 20;
    header.writeUInt32BE(slice.readUInt32LE(4), record);
    header.writeUInt32BE(offset, record + 8);
    header.writeUInt32BE(slice.length, record + 12);
    offset += slice.length;
  });
  return Buffer.concat([header, ...slices]);
}

async function makeApp(name, executable, files) {
  const dir = path.join(directory, name + '.app');
  await fs.mkdir(dir);
  await fs.writeFile(path.join(dir, 'Sample'), executable);
  for (const [file, content] of Object.entries(files)) await fs.writeFile(path.join(dir, file), content);
  return dir;
}

const inspectFixture = async file => ({
  app: { path: file, bundleId: 'com.example.sample', version: '1', architectures: ['arm64', 'x86_64'] },
  size: await fs.stat(path.join(file, 'Sample')).then(stat => stat.size)
});

test('compares arm64 and x86_64 Simulator symbols and files, and exports escaped evidence', async () => {
  const common = () => macho([['_sameIntel', [7, 8]]], { architecture: 'x86_64' });
  const baseline = await makeApp('baseline', fat(macho([['_changed', [1, 2]], ['_removed', [10, 11]]]), common()), { 'asset.txt': 'v1', 'old.txt': 'old' });
  const target = await makeApp('target', fat(macho([['_changed', [1, 3]], ['_new<&>', [10, 11]]]), common()), { 'asset.txt': 'v2', 'new.txt': 'new' });
  const compare = new AppVersionDiff(inspectFixture);
  await compare.select('baseline', baseline);
  await compare.select('target', target);
  const report = await compare.compare();
  assert.deepEqual(report.symbols.map(item => [item.name, item.kind]), [['_changed', 'changed'], ['_new<&>', 'added'], ['_removed', 'removed']]);
  assert.equal(report.unchangedSymbols, 1);
  assert.deepEqual(report.files.map(item => [item.path, item.kind]), [['Sample', 'changed'], ['asset.txt', 'changed'], ['new.txt', 'added'], ['old.txt', 'removed']]);
  assert.deepEqual(compare.evidence(report.id, 0), { baseline: '01 02\n', target: '01 03\n', truncated: false });
  const html = path.join(directory, 'report.html');
  compare.export(report.id, html);
  const reportHtml = await fs.readFile(html, 'utf8');
  assert.match(reportHtml, /_new&lt;&amp;&gt;/);
  assert.match(reportHtml, /01 03/);
  compare.clear('target');
  assert.throws(() => compare.evidence(report.id, 0), /报告已失效/);
});

test('uses file differences for stripped binaries and cancels a new comparison without publishing a report', async () => {
  const baseline = await makeApp('symbols', macho([['_visible', [1, 2]]]), {});
  const stripped = await makeApp('stripped', macho([['_visible', [1, 3]]], { stripped: true }), {});
  const compare = new AppVersionDiff(inspectFixture);
  await compare.select('baseline', baseline);
  await compare.select('target', stripped);
  const pending = compare.compare();
  compare.cancel();
  await assert.rejects(pending, /已取消对比/);
  assert.equal(compare.state().report, undefined);
  const report = await compare.compare();
  assert.deepEqual(report.symbols, []);
  assert.equal(report.files[0].kind, 'changed');
  assert(report.notes.some(note => note.includes('缺少可匹配符号')));
});
