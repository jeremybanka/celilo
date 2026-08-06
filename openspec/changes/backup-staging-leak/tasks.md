## 1. Stop the multiplier

- [x] 1.1 Give `ensureBackupSweepSubscriber` an explicit `timeoutMs` sized to a full serial sweep, replacing the inherited 60s bus default (`apps/celilo/src/services/backup-sweep.ts`). **Empirical basis:** one forgejo backup measured 2026-08-06 takes **~5.5 minutes** (1.3 GB result, 3.9 GB peak staging). The sweep is serial across all due modules, so budget the sum, not one module
- [x] 1.2 **Sequence group 2 before group 1.** The reaper is kill-mode agnostic — it reclaims by pid liveness, so it covers a timeout, an OOM, a Ctrl-C and a reboot identically. Shipping the timeout first narrows one kill mode and leaves the rest uncovered, for no gain. (An earlier, stronger justification citing a ~100 MB OOM margin was retracted — see design.md Risks and #593)
- [x] 1.3 Set the sweep's `maxAttempts` to 1 — the next hourly tick is the retry; bus-level retry only multiplies orphans (design Decision 2)
- [x] 1.4 Unit-test that the registration passes both values, so a future default change cannot silently reintroduce 60s/3
- [x] 1.5 **The upsert is fine; the CALL is the gap.** `bus.subscribe` does `UPDATE … SET max_attempts = ?, timeout_ms = ?` on an existing row by name (`packages/event-bus/src/bus.ts`), so the new values land *if the registration runs*. But `ensureBackupSweepSubscriber` is only reached from `registerModuleSubscriptions` (`module-subscriptions.ts:104`), which runs on module **import/update** — not on an apt upgrade of the CLI. celilo-mgr already has the row at 60s/3, so shipping this change alone leaves production unchanged until some module with an `on_backup` hook happens to be updated.
- [x] 1.6 Make the corrected registration actually land on upgrade — re-register the sweep on a path that runs after a CLI upgrade (system migrate / init, or the dispatcher's own startup) rather than only on module import. Verify on celilo-mgr with `celilo events list-subscribers` showing the new `timeout_ms`/`max_attempts`, not by assuming the deploy applied it

## 2. Reclaim staging independently of process exit

- [x] 2.1 Add a liveness predicate for a backup's owning process, reusing `module-operations`' existing pid tracking and its `abandoned (expired)` / `abandoned (not running)` logic rather than a second implementation (`apps/celilo/src/services/module-operations.ts`)
- [x] 2.2 Implement the reaper: enumerate `celilo-backup-*` in the temp dir, recover the record id from the directory name, remove the directory when the record is terminal, absent, or its owning pid is dead (design Decision 1)
- [x] 2.3 Wire the reaper to run at the start of `runBackupSweep`, injected as a dep in the existing injected-deps style so it tests with no filesystem
- [x] 2.4 Unit-test the three reclaim cases and the must-not-reclaim case: terminal record → removed; absent record → removed; dead pid + pending record → removed; **live pid → left intact**
- [x] 2.5 Unit-test that a malformed or unrelated directory name in the temp dir is ignored, not deleted — the reaper runs as a privileged sweep over a shared directory

## 3. Stop reporting dead backups as in progress

- [x] 3.1 When the reaper establishes a backup's process is dead and its record is still pending, mark the record failed with a reason naming the abandonment (design Decision 3)
- [x] 3.2 Unit-test that an abandoned record resolves to failed and no longer appears as in progress
- [x] 3.3 Verify the `backups` drift check (`audit/backups.ts`, `audit/backup-source.ts`) measures staleness against *successful* backups only, so an abandoned attempt cannot satisfy a module's schedule — CONFIRMED: `backup-source.ts:29` filters `eq(backups.status, 'completed')` and skips rows without `completedAt`, so an abandoned attempt can never satisfy a cadence

## 4. The `disk_space` built-in check

- [ ] 4.1 Verify `node:fs.statfs` is available in the Bun version celilo runs on before building on it (design Risks)
- [ ] 4.2 Add `disk_space` to `DriftCategory` (`apps/celilo/src/services/audit/types.ts`)
- [ ] 4.3 Implement `apps/celilo/src/services/audit/disk-space.ts` — pure findings function over measurement results, mirroring `audit/machines-reachable.ts`, with thresholds `drift` ≥ 85% and `blocked` ≥ 95%
- [ ] 4.4 Implement the measurement probe: `statfs` for the local management box, `df -P /` over SSH for the rest, with the same `BatchMode=yes` / `ConnectTimeout` bounding `probeMachines()` uses
- [ ] 4.5 **The local box must be MEASURED, not exempted** — `probeMachines()` skips probing it because it cannot SSH to itself; inheriting that shortcut skips the one machine this change exists to protect (design Decision 4)
- [ ] 4.6 Report an unmeasurable machine as a `todo` finding (records, never pages) rather than as healthy — `machines_reachable` is already paging for that host
- [ ] 4.7 Unit-test the findings function: above threshold → finding naming the system and its usage; below → none; mixed fleet → only the offender; unmeasurable → `todo`
- [ ] 4.8 Unit-test that the local management box appears in the results

## 5. Make it schedulable as a monitor

- [ ] 5.1 Add `disk_space` to `SCHEDULABLE_BUILTIN_CHECKS` and wire it in `runBuiltinCheckForMonitor` (`apps/celilo/src/services/alerting/builtin-source.ts`)
- [ ] 5.2 Set `TARGET_KIND_BY_CATEGORY.disk_space = 'machine'` so suppression inherits the machine topology (`apps/celilo/src/services/alerting/builtin-monitors.ts`)
- [ ] 5.3 Add the category label to `apps/celilo/src/cli/tui/audit-state.ts`
- [ ] 5.4 Add `disk_space` as a `monitor add` completion target (`apps/celilo/src/cli/completion.ts`), then `bun run test:completion`
- [ ] 5.5 Integration-test that `monitor add disk_space` → `monitor run disk_space` produces alert keys of the form `builtin:disk_space/machine:<hostname>`

## 6. Gates and inventory

- [x] 6.1 `bunx tsc --noEmit` and `bunx biome check src/` clean
- [x] 6.2 Run the directly affected suites: backup services, alerting, audit
- [x] 6.3 Update `apps/celilo/CELILO_SUBSYSTEMS.md` — new `disk_space` audit check and the staging reaper are core-system primitives (CLAUDE.md: the inventory is part of "done")
- [x] 6.4 Add a changeset for `@celilo/cli` — semver level is the operator's call, not one to make alone

## 7. Ship it and prove it on the fleet

- [ ] 7.1 Publish `@celilo/cli` → `.deb` → apt → `apt upgrade` on celilo-mgr (no module republish; nothing here touches `@celilo/capabilities`)
- [ ] 7.2 **Retire the stopgap — the sweep is currently PAUSED on celilo-mgr.** Subscriber row id 21 has `pattern = paused.backup.sweep`; restore it to `timer.tick.1h`. Do this only AFTER the reaper (group 2) is deployed, or the leak resumes at ~4.8 GB/hour with nothing reclaiming it
- [ ] 7.3 Confirm the first post-restore sweep reclaims staging with no operator action, and that a tick produces **one** attempt rather than three
- [ ] 7.4 `celilo monitor add disk_space --interval 15m` and assign an escalation policy
- [ ] 7.5 `celilo monitor add backups --interval 1h` — needs no code from this change, and closes the gap that hid four days of zero forgejo backups
- [ ] 7.6 Verify by the real signal, not by "it ran": `df -h /` stable across several hourly ticks; `celilo backup list` shows a **completed** forgejo backup — the first in over four days; `celilo monitor list` shows both new monitors
- [ ] 7.7 Reply on the originating brief with before/after `df` and the completed-backup evidence
