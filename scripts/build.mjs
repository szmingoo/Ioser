import { build } from 'esbuild';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
const { version } = JSON.parse(await readFile('package.json', 'utf8'));
const defaultPrompt = await readFile('prompts/test-cases.md', 'utf8');
if (!defaultPrompt.trim()) throw new Error('默认提示词 prompts/test-cases.md 为空。');
await import('./prepare-report-assets.mjs');
await mkdir('dist', { recursive: true });
const chunks = await Promise.all([['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512], ['ic10', 1024]].map(async ([type, size]) => {
  const png = await sharp('assets/icon.svg').resize(size, size).png().toBuffer();
  const chunk = Buffer.alloc(8); chunk.write(type, 0, 'ascii'); chunk.writeUInt32BE(png.length + 8, 4);
  return Buffer.concat([chunk, png]);
}));
const header = Buffer.alloc(8); header.write('icns'); header.writeUInt32BE(8 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 4);
await writeFile('assets/icon.icns', Buffer.concat([header, ...chunks]));
await Promise.all([
  build({ entryPoints: ['src/main/index.ts'], outfile: 'dist/main.cjs', bundle: true, platform: 'node', format: 'cjs', packages: 'external', sourcemap: true, define: { IOSER_DEFAULT_PROMPT: JSON.stringify(defaultPrompt) } }),
  build({ entryPoints: ['src/main/preload.ts'], outfile: 'dist/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] }),
  build({ entryPoints: ['src/main/worker.ts'], outfile: 'dist/worker.cjs', bundle: true, platform: 'node', format: 'cjs', packages: 'external', sourcemap: true }),
  build({ entryPoints: ['src/renderer/main.tsx'], outfile: 'dist/renderer.js', bundle: true, platform: 'browser', format: 'iife', minify: true, sourcemap: true, define: { IOSER_VERSION: JSON.stringify(version) } })
]);
await copyFile('src/renderer/index.html', 'dist/index.html');
