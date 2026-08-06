---
'@celilo/cli': minor
'@celilo/core': patch
---

Sweep abandoned module-operation rows, and read repeated abandonment as a symptom (#581)

An operation whose process dies without recording an outcome left an
`in_progress` row behind forever — 85 of them on celilo-mgr, the oldest 62 days
old, burying the one thing `celilo module operations list` exists to show.

- `celilo-operations-sweep`, an ordinary bus subscriber on `timer.tick.1h`,
  runs the existing `celilo module operations clear` hourly. No new scheduler.
- `celilo module operations list` now shows only what holds the lock;
  abandoned rows are summarised, and `--abandoned` lists them.
- New `abandoned_operations` audit category: ≥3 abandonments of the same
  (module, operation) within 7 days is a `drift` finding — the fingerprint of an
  operation being killed mid-flight rather than stale bookkeeping. Schedulable
  as a `builtin_check` monitor.
