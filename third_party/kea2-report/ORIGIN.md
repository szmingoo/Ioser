# Kea2 report source and adaptation

Upstream: https://github.com/ecnusse/Kea2

Commit: `a294f566527aacf629a0793c53e70fb020824d0e`

The implementation references `kea2/report/` at the pinned revision, including
the report generator, mixins, widget coverage, report merger, and Jinja templates.
The upstream license is preserved as `LICENSE`.

The desktop application's runnable template is `assets/reports/kea2-report.njk`.
The TypeScript adapter in `src/main/kea-report.ts` supplies real iOS observations
in the original template's data contract. Nunjucks replaces Jinja2 in the Node
runtime. Android-specific metrics are explicitly identified as unavailable or
renamed to the corresponding iOS observation, rather than synthesized.

See `assets/reports/NOTICE.md` for license and adaptation details.
