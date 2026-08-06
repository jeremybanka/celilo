---
'@celilo/cli': minor
---

Add a `disk_space` built-in check, schedulable as a monitor.

A filling filesystem had no detector anywhere in the fleet. celilo-mgr climbed
to 34% at ~4.8 GB/hour on leaked backup staging and the only reason anyone
noticed was an operator running `df` by eye — all eighteen configured monitors
watched module health or machine reachability, none looked at disk.

`celilo monitor add disk_space --interval 15m` now schedules it alongside
`machines_reachable`. Thresholds are deliberately early — `drift` at 85%,
`blocked` at 95% — because a check that fires at exhaustion reports an outage
instead of preventing one.

The management box is **measured, not exempted**. `probeMachines()` reports the
local host reachable without probing it, which is right for reachability and
wrong for disk: the management server stages backups, caches modules and writes
the logs, so it is the likeliest host to fill and the one that did. Local reads
`statfs`; remote runs `df -P /` over the same bounded SSH. `percentUsed` matches
`df`'s capacity semantics so an alert and an operator's own `df` agree.

An unmeasurable host records a `todo` finding rather than reading as healthy —
it never pages, because `machines_reachable` is already alerting for that host.
