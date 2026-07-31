---
'@celilo/cli': minor
'@celilo/core': minor
---

Stop a wedged module operation from blocking backups forever, and alert when backups stop happening

A `module deploy` suspended with Ctrl-Z on a lost terminal held the module-operation
lock for 20 days and silently blocked every backup on the fleet. `kill(pid, 0)` — the
old liveness test — reports a STOPPED process as alive, so the row never aged out.

- `checkInFlight()` now releases a row that is gone, stopped/zombie (`isPidRunnable`,
  via `ps -o state=`), or older than a 2h TTL. The TTL is not redundancy: pids are
  recycled, so an old row eventually names an unrelated healthy process and no
  liveness check can tell the difference.
- New `celilo module operations [list|clear] [--all]` to see and release the lock.
  The refusal message used to say "wait for it to complete", which for a suspended
  process could never come true, and no command existed to inspect the table.
- The `backups` freshness check is now schedulable as a `builtin_check` monitor
  (`celilo monitor add backups --interval 1h`). It already existed and nothing ever
  ran it, which is why a fleet with no working backups produced no signal for weeks.
- An unset `backup.schedule` now means `daily` rather than `manual`. Treating "the
  author didn't say" as "never check" is what let modules go months without a backup
  in silence. Opting out now takes an explicit `schedule: manual`.
