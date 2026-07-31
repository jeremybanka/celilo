---
'@celilo/cli': minor
'@celilo/core': patch
---

Run backups on the schedule modules already declare.

`backup.schedule` in a manifest was decorative: nothing acted on it, so a module
declaring `daily` was backed up only when a human typed `celilo module backup`.
Adds `celilo backup sweep`, registered as an ordinary event-bus subscriber on
`timer.tick.1h` — the same mechanism the alerting sweep uses, so it inherits the
dispatcher's restart-survival, retry, and dedup rather than introducing a
scheduler.

The sweep arms itself: any module declaring an `on_backup` hook registers the
subscriber on install or update. An explicit `schedule: manual` is never
auto-backed-up; an undeclared schedule is not treated as manual. A run skipped
because another module operation held the in-flight lock is recorded as skipped
and retried on the next tick, never as a failure.
