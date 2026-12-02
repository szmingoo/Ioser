import { mkdir, copyFile } from 'node:fs/promises';
await mkdir('assets/reports/vendor/fonts', { recursive: true });
await mkdir('assets/licenses', { recursive: true });
for (const [source, target] of [['third_party/kea2-core/LICENSE', 'LICENSE.kea2'], ['third_party/fastbot3/LICENSE', 'LICENSE.fastbot3'], ['third_party/kea2-core/ORIGIN.md', 'ORIGIN.kea2.md'], ['third_party/fastbot3/ORIGIN.md', 'ORIGIN.fastbot3.md'], ['third_party/kea2-report/ORIGIN.md', 'ORIGIN.kea2-report.md']]) await copyFile(source, 'assets/licenses/' + target);
for (const [source, target] of [
  ['bootstrap/dist/css/bootstrap.min.css', 'bootstrap.min.css'],
  ['bootstrap/dist/js/bootstrap.bundle.min.js', 'bootstrap.bundle.min.js'],
  ['bootstrap/LICENSE', 'LICENSE.bootstrap'],
  ['bootstrap-icons/font/bootstrap-icons.css', 'bootstrap-icons.css'],
  ['bootstrap-icons/font/fonts/bootstrap-icons.woff2', 'fonts/bootstrap-icons.woff2'],
  ['bootstrap-icons/font/fonts/bootstrap-icons.woff', 'fonts/bootstrap-icons.woff'],
  ['bootstrap-icons/LICENSE.md', 'LICENSE.bootstrap-icons'],
  ['chart.js/dist/chart.umd.js', 'chart.umd.js'],
  ['chart.js/LICENSE.md', 'LICENSE.chartjs'],
]) await copyFile(`node_modules/${source}`, `assets/reports/vendor/${target}`);
