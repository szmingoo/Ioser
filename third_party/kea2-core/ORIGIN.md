# Kea2 execution reference

Source: https://github.com/ecnusse/Kea2/tree/a294f566527aacf629a0793c53e70fb020824d0e/kea2

The pinned source link above contains the original execution, driver, result,
log watcher, and syncer sources. The original license is retained in `LICENSE`.
See [the reporting source notes](../kea2-report/ORIGIN.md) for the report template.

The review traced the launcher/options/loader into KeaTestRunner, static vs live
drivers, invariant checks, precondition/probability/max-tries selection, property
start/end records, stopping/cleanup, result flushing and screenshot/report mapping.
It also examined hybrid setup/teardown and breakpoints, conditional widget/tree
blocking, FBM snapshot/delta merge and file locks, versioned configuration updates,
report re-generation/merging, and the upstream selector/XPath tests.

Runtime adaptations:

- src/main/rule-scheduler.ts ports shared-threshold candidate filtering and
  single-property selection. StabilityRunner runs all eligible invariants against
  the same hierarchy and observes post-property pages before more exploration.
- JSON rules provide AND guards, assertions, probability and maxTries. WDA replaces
  uiautomator2 for live operations; immutable iOS snapshots replace static U2.
- A per-cycle rule/state guard and 100-property chain limit prevent starvation.
  Explicit passes and interrupted outcomes avoid counting cancellation as success.
- Append-only event evidence, atomic checkpoints, final flushing and interrupted
  history recovery replace Android file pulling/background deletion.
- Reports retain official unique-property counts, failure/error grouping, scenario
  endpoints, three trends, page/control details and the original interactive UI.
  Screenshot-off mode still shows violations; planned markers use pre-action PNGs.

Platform-specific differences are explicit: Android Activity/ANR/ADB/JNI/ELF,
Android selectors, Python unittest scripts and their shared Python state cannot
run unchanged through WDA. JSON rules are not a Python/Kea2 compatibility layer.
Hybrid Python entry points, widget.block.py and Android FBM/report merging have
been inspected but are not exposed as Ioser features. No complete Kea2 runtime
parity or exhaustive real-app coverage is claimed.

Reviewing upstream code did not mean copying its global singleton result state,
blanket exception swallowing, retrying mutating requests, or Android process-name
kills. Ioser keeps session ownership and errors explicit.
