# Kea2 report source snapshot

Upstream: https://github.com/ecnusse/Kea2

Commit: `a294f566527aacf629a0793c53e70fb020824d0e`

`upstream/` is an unmodified snapshot of `kea2/report/`: the report generator,
crash/screenshot/path mixins, widget coverage analysis, report merger, utilities,
and both original Jinja templates. The upstream license is preserved as `LICENSE`.
The snapshot is used as the implementation reference and to verify feature parity.
It does not install or run the Android testing engine.

The desktop application's runnable template is `assets/reports/kea2-report.njk`.
The TypeScript adapter in `src/main/kea-report.ts` supplies real iOS observations
in the original template's data contract. Nunjucks replaces Jinja2 in the Node
runtime. Android-specific metrics are explicitly identified as unavailable or
renamed to the corresponding iOS observation, rather than synthesized.

See `assets/reports/NOTICE.md` for license and adaptation details.
