---
---

e2e coverage for the seams the alerting rollout exposed, plus the simulator
fidelity fix that made two of them testable.

No workspace package is released. `@celilo/e2e` is in this config's `ignore`
list, so its version is bumped by hand; `modules/signal` ships through the
celilo registry on its `manifest.yml#version`, not through npm.
