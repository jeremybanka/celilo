## Why

Every scheduled forgejo backup on celilo-mgr is killed mid-flight and strands
1.5–3 GB in `/tmp`, forever. The subscriber `celilo-backup-sweep` carries the
event bus's default `timeout_ms: 60000`; the forgejo `on_backup` hook cannot
finish in 60 seconds (its own internal step timeouts are 120 s and 180 s). At
t=60 s `dispatcher.ts` calls `proc.kill()`, so the `finally { rmSync(tempDir) }`
in `backup-create.ts` never runs. `max_attempts: 3` repeats it three times an
hour, forever.

Measured on celilo-mgr under controlled conditions: staging was cleared to a
known floor at 19:05 UTC, and 5.7 hours later held 27 GB across 18 directories
— **~4.8 GB/hour**, roughly 15 hours from a full root filesystem on the
production control server.

The directory timestamps are the diagnosis printed literally:

```
19:20 19:22 19:23 | 20:20 20:21 20:23 | 21:20 21:21 21:23
22:20 22:22 22:23 | 23:21 23:22 23:23 | 00:21 00:22 00:23
```

Exactly three per hourly tick, six ticks, eighteen directories — `max_attempts:
3` against `timer.tick.1h`, rendered on disk. This is why the retry count is
part of the fix and not a detail: the multiplier is measurable, not inferred.

An earlier reading of this rate (~14 GB/day, ~6 days of runway) was wrong by
roughly 8×. That sample was taken after the operator had already hand-cleared
older directories, so it measured a trough and reported it as steady state. The
correction matters: it is the difference between a planning problem and a
same-day outage.

forgejo has not produced a successful backup in at least four days, so the
fleet's forge — which hosts this repository — has been silently unprotected the
whole time.

Nothing noticed. There is no disk-usage monitor anywhere in the fleet; all 18
configured monitors watch module health or machine reachability. The operator
found this by running `df` by eye.

## What Changes

- Give `celilo-backup-sweep` a timeout budget that fits a real multi-gigabyte
  backup, instead of silently inheriting the bus default of 60 s.
- Reap orphaned `celilo-backup-*` staging directories that have no live owning
  process. A `finally` block cannot clean up after a signal-killed process, so
  cleanup must not depend on one. This is the load-bearing fix: it bounds the
  damage from *any* future mid-flight kill, not just this timeout.
- Mark a backup whose process died without recording an outcome as failed
  rather than leaving its record `pending` forever (9 such rows on celilo-mgr).
- Add a `disk_space` built-in audit check and make it schedulable as a
  `builtin_check` monitor, so filling disks alert instead of being spotted by
  eye.

Not in scope, deliberately: growing the VM's disk. The disk is correctly sized
for steady state (10% used once the orphans are cleared); resizing would only
buy time against a leak.

## Capabilities

### New Capabilities

None. Both changes extend existing specced behavior.

### Modified Capabilities

- `management-server-backup`: staging-directory lifecycle becomes durable —
  orphaned staging is reclaimed independently of process exit, the scheduled
  sweep declares a timeout budget sized to the work, and a backup whose process
  dies is recorded as failed rather than left pending.
- `alerting`: `disk_space` joins the schedulable built-in checks, projecting
  per-system filesystem usage into alert keys.

## Impact

**Code**
- `apps/celilo/src/services/backup-sweep.ts` — subscriber registration gains an
  explicit `timeoutMs`; the sweep reaps orphaned staging before it runs.
- `apps/celilo/src/services/backup-create.ts` — three `finally`-based cleanups
  (system, module, import paths) stop being the only cleanup mechanism.
- `apps/celilo/src/services/audit/` — new `disk-space.ts` check.
- `apps/celilo/src/services/audit/types.ts` — `DriftCategory` gains
  `disk_space`.
- `apps/celilo/src/services/alerting/builtin-source.ts` — add to
  `SCHEDULABLE_BUILTIN_CHECKS` and wire the runner.
- `apps/celilo/src/services/alerting/builtin-monitors.ts` —
  `TARGET_KIND_BY_CATEGORY.disk_space`.
- `apps/celilo/src/cli/tui/audit-state.ts` — category label.
- `apps/celilo/src/cli/completion.ts` — `disk_space` as a `monitor add` target.

**Design trap to respect.** `probeMachines()` deliberately reports the local
management box reachable *without* probing it, because celilo-mgr cannot SSH to
itself. A disk check that inherits that shortcut would skip the exact machine
this change exists to protect. The `disk_space` check must read local `statfs`
for celilo-mgr and remote `df` for everything else.

**Operational.** Once shipped, `celilo monitor add disk_space --interval 15m`
on celilo-mgr; assign an escalation policy.

**celilo-mgr is currently on a manual stopgap that this change must retire.**
The leak was stopped by neutralising the `celilo-backup-sweep` subscriber's
pattern on the live bus (`timer.tick.1h` → `paused.backup.sweep`, row id 21),
and staging was cleared by hand twice (25 G → 11 G, then 38 G → 11 G). The
pause is deliberately fragile: `ensureBackupSweepSubscriber` upserts the
pattern on every module import/update, so the next `celilo module update`
restores `timer.tick.1h` and restarts the leak. Restoring the pattern is part
of shipping this change, and must not happen before the reaper exists.

**Related defects found while diagnosing, filed separately.** Two concurrent
`events run` dispatchers against one `celilo-events.service`, doubling every
handler execution; 85 abandoned module-operation rows that nothing sweeps;
uncapped journald at 2.1 GB.
