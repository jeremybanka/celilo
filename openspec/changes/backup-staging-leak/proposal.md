## Why

Every scheduled forgejo backup on celilo-mgr is killed mid-flight and strands
1.5–3 GB in `/tmp`, forever. The subscriber `celilo-backup-sweep` carries the
event bus's default `timeout_ms: 60000`; the forgejo `on_backup` hook cannot
finish in 60 seconds (its own internal step timeouts are 120 s and 180 s). At
t=60 s `dispatcher.ts` calls `proc.kill()`, so the `finally { rmSync(tempDir) }`
in `backup-create.ts` never runs. `max_attempts: 3` repeats it three times an
hour, forever.

Measured on celilo-mgr 2026-08-05: 15 GB of orphaned staging across 10
directories, all under 26 hours old — a ~14 GB/day accumulation against 88 GB
free, roughly six days from a full root filesystem on the production control
server. forgejo has not produced a successful backup in at least four days, so
the fleet's forge has been silently unprotected the whole time.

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
on celilo-mgr; assign an escalation policy. The 15 GB already stranded was
cleared by hand on 2026-08-05 (25 G → 11 G, 23% → 10%) — the reaper is what
keeps it clear.

**Related defects found while diagnosing, filed separately.** Two concurrent
`events run` dispatchers against one `celilo-events.service`, doubling every
handler execution; 85 abandoned module-operation rows that nothing sweeps;
uncapped journald at 2.1 GB.
