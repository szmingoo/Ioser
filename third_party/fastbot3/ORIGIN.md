# Fastbot3 numerical policy adaptation

Source: https://github.com/zhangzhao4444/Fastbot3/tree/177807df60a8281921435462fe7b98910ad5fcfc/android/native/agent

This exact commit is recorded in Kea2's assets/fastbot3-build.json at its pinned
revision. Zhao Zhang authored DoubleSarsaAgent and ReuseDecisionTuning.
The pinned source link above contains the original C++ implementation.
The Fastbot Revised License is retained in `LICENSE`.

src/main/double-sarsa.ts adapts calculateAlphaByVisitCount, the five-step
updateQValues loop (independent Q-table choice per historical action and bootstrap
from the other table), selectActionByQValue's table selection/Gumbel-max, new-target
probability and loop/diversity prior. Gamma=.8, minimum alpha=.25, initial alpha=.5,
window=5 and temperature=.1 follow that source. Hand-calculated update tests cover
both tables and multi-step returns.

ExplorationGraph supplies WDA state/action identities instead of Android Activity
and native widget abstractions. It keeps untried-action preference and adds BFS
frontier navigation across all observed stochastic outcomes. Failed commands get
a penalty. Scripted actions/restarts end the learning episode so unrelated page
changes do not become inferred exploration transitions. A seeded generator makes
policy choices reviewable; actual app behavior remains nondeterministic.

Only action-to-state counts are reused across runs. Like the upstream default,
Q tables start fresh; diagnostic per-run Q tables are saved in graph.json.
The versioned, bounded JSON model is not the upstream FlatBuffers FBM format and
does not merge Android models. No Android libraries or Fastbot iOS binaries ship.
This is a policy adaptation plus Ioser navigation, not the entire Fastbot engine.
