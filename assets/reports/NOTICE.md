# Kea2 report template

`kea2-report.njk` is adapted from the `kea2-python` 1.2.4
`kea2/report/templates/bug_report_template.html` template.
Source: https://github.com/ecnusse/Kea2
Official source commit: `a294f566527aacf629a0793c53e70fb020824d0e`.
The original implementation is in `kea2/report/` at the pinned revision.

The Kea2 Revised License is retained in `LICENSE.kea2`. It restricts the
template and derived work to internal use and prohibits distribution to
third parties except as permitted in that license. The application is private;
its metadata does not replace these restrictions.

Changes: Jinja2 to Nunjucks syntax adaptation, Ioser naming, local offline
assets, iOS metric labels, per-step screenshot settings, operation evidence,
pre-operation position overlays, escaped search text, correct collection truth
semantics, and failure lists that remain available with screenshots disabled.
The original layout, CSS, charts, filters, pagination, and error detail UI are
retained. Kea2 scheduling and Fastbot3 numerical policy adaptations are documented
under third_party/kea2-core and third_party/fastbot3; no Android engine is run.

Bootstrap, Bootstrap Icons, and Chart.js retain their MIT license files in
`vendor/` after `npm run build` or `node scripts/prepare-report-assets.mjs` prepares assets.
