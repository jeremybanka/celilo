# Design — backup-staging-leak

## Context

See proposal.md — Why. The mechanism in one line: `dispatcher.ts` kills the
handler at `timeout_ms`, so `backup-create.ts`'s `finally` never runs and the
staging directory survives the process.

Three existing facts shape everything below.

**The staging directory is named after the backup record.**
`join(tmpdir(), 'celilo-backup-' + record.id)`, in all three creation sites
(`createSystemStateBackup`, `createModuleBackup`, `importModuleBackup`). A
directory on disk therefore identifies its own backup record with no bookkeeping
file, no lockfile, and no new state.

**celilo already knows whether a process is alive.** `module-operations`
distinguishes `abandoned (expired)` from `abandoned (not running)` — it stores
the owning pid and tests liveness. Every backup calls `startOperation(moduleId,
'backup')`, so every staging directory has a corresponding operation row with a
pid.

**`machines_reachable` is the working precedent for a scheduled built-in
check**, and `probeMachines()` shows both the pattern to copy and the trap not
to copy (see Decision 4).

## Goals / Non-Goals

**Goals**
- Staging reclamation that does not depend on process exit.
- A scheduled backup that can actually finish.
- Disk exhaustion that alerts.

**Non-Goals**
- Resizing the VM. The disk is correctly sized; 10% used at steady state.
- Making the backup itself faster or smaller. Streaming tar directly into the
  cipher would remove one full-size copy of the envelope, which is worth doing
  and is not this change — it alters the envelope pipeline that restore reads,
  and this change should not touch restore.
- Disk coverage for container_service systems (LXCs/VMs). v1 covers the machine
  pool, which includes the management server — the host that actually fills.
  Extending to containers is a follow-up (see Decision 4).
- Fixing the duplicate dispatcher (#580) or the abandoned-operation backlog
  (#581). Both were found here; both stand alone.

## Decisions

### 1. Reap by record identity and pid liveness, not by age

**Decision.** At the start of each sweep, enumerate `celilo-backup-*` in the
temp dir, recover the record id from the directory name, and remove the
directory when its backup is no longer running — the record reached a terminal
state, or the record is absent, or the owning operation's pid is not alive.

**Why not an age heuristic.** "Older than N hours" is the obvious cheap
version and it is wrong in both directions: it deletes a legitimately
long-running backup of a large forge, and it retains an orphan for N hours
after the space is needed. The correlation observed on celilo-mgr was exact —
9 pending records, 9 dead processes, 10 orphaned directories — so identity is
available and precise. Age would be guessing at something we can look up.

**Why not a lockfile or pidfile in the staging dir.** It adds a second source
of truth that can itself be stranded, and it would be written by the same
process whose death is the problem. The operation row already survives the
process; the directory name already carries the join key. Nothing new is
needed.

**Why at sweep start rather than continuously.** The sweep is the only thing
that creates staging on a schedule, so it is where the orphans come from and
the natural place to clean up before making more. A separate reaper subscriber
would be a second scheduled mechanism for one caller's mess.

### 2. `max_attempts: 1` matters as much as the larger timeout

**Decision.** Raise the sweep's `timeoutMs` explicitly, and drop
`max_attempts` from 3 to 1.

**Why.** These are separable bugs and the retry is the one that turned a
failure into a leak. A pass that is structurally unable to finish is not a
transient fault; retrying it three times per tick produced three killed
attempts and three orphans per hour instead of one. The backup sweep already
has a natural retry — the next hourly tick — so bus-level retry buys nothing
and multiplies damage. This is why the timeout alone is an insufficient fix:
it moves the threshold without removing the multiplier.

**Budget size.** The sweep is serial across all due modules, so the budget
covers the sum, not the slowest module. A generous flat budget (hours) is
correct now and has a known ceiling: as the fleet grows the sum grows, and
eventually one number cannot fit it. The upgrade path is for the sweep to emit
a per-module backup event and let each carry its own budget, which is a change
to the event topology and not worth doing before the flat number is felt to
pinch. The reaper is what makes the ceiling non-catastrophic — an overrun then
costs a failed backup rather than permanently-lost disk.

**Trade-off named.** `dispatcher.ts` reclaims stuck deliveries at
`timeout_ms × multiplier`, so a larger budget means a genuinely wedged sweep is
reclaimed proportionally later. Acceptable: the failure it delays is one
skipped backup cycle, and the alternative is the current guaranteed failure.

### 3. Resolve dead backups' records where liveness is already known

**Decision.** When the reaper establishes that a backup's process is dead and
its record is still pending, mark the record failed with a reason naming the
abandonment.

**Why here.** The reaper is already doing the liveness lookup for the
directory; resolving the record is the same fact applied to a second place it
was already wrong. Splitting it into its own pass would duplicate the lookup.
This is what stops `celilo backup list` from showing nine phantom in-progress
backups, and — because the `backups` drift check reads these records — what
stops a permanently-pending record from masking a module as recently backed up.

### 4. `disk_space` reuses the machine probe's shape but not its local exemption

**Decision.** New `audit/disk-space.ts` producing `DriftFinding`s, added to
`SCHEDULABLE_BUILTIN_CHECKS`, with target kind `machine`. Iterate the machine
pool. For the local management box read `statfs` directly; for the rest run
`df -P /` over SSH with the same `BatchMode`/`ConnectTimeout` bounding
`probeMachines()` uses.

**The trap, explicitly.** `probeMachines()` reports the local box reachable
*without probing it*, because celilo runs there as a user with no SSH key for
itself and a self-probe fails on a healthy host. That exemption is right for
reachability and wrong for disk: the management server stages backups, caches
modules, and writes logs, so it is the likeliest host to fill — and it is the
host that filled. Copying the probe's structure while inheriting its local
shortcut would produce a disk check that skips the only machine this change
exists to protect. Local reads `statfs`; there is no reachability question to
answer about the box running the code.

**Why kind `machine` rather than `system`.** Suppression resolves an alert's
ancestors through the deployment topology by target kind. `machine` inherits
the correct behaviour for free — a machine that is unreachable suppresses its
own disk alert instead of paging twice for one dead host. Per CLAUDE.md,
`system` is the right *word* for the general "anything that hosts a
deployment", and when container systems are added (Non-Goals) the kind question
genuinely reopens. It does not need to be answered to cover the machine pool.

**Unreachable ≠ healthy.** A machine that cannot be measured yields a `todo`
finding, which records without paging. `todo` is the existing severity for
"recorded but never pages", and `machines_reachable` is already paging for that
host — a second page for the same cause is noise.

**Thresholds.** Constants: `drift` at 85%, `blocked` at 95%. Deliberately not
configurable yet — one operator, one fleet, and a config surface for a number
nobody has wanted to change is speculative. The upgrade path is a system config
key.

**Which filesystem.** Root. On celilo-mgr `/tmp` is on root, so staging growth
shows up there. A host with a separate `/tmp` or `/var` mount would need those
measured too; noted rather than built, because no host in the fleet has one.

## Risks / Trade-offs

**Reaper deletes a live backup's staging** → It only removes directories whose
record is terminal or whose owning pid is not alive; a running backup satisfies
neither. Covered by the "Live staging is never reclaimed" scenario.

**A pid is reused by an unrelated process, so an orphan looks alive** → The
orphan survives until the next sweep re-checks. Failure mode is delayed
cleanup, not deletion of live data — the safe direction.

**Larger timeout delays reclamation of a wedged sweep** → Accepted, Decision 2.

**A second kill mode may exist, but the evidence for it did not survive
scrutiny** → Measured 2026-08-06 by running `celilo module backup forgejo`
manually (not bus-dispatched, so the 60 s limit did not apply). It succeeded,
and the instrumentation is the point:

```
06:19:15  tmp=16K    mem_avail=2926MB   ← start
06:20:16  tmp=1.4G   mem_avail=2766MB   ← 60s: the sweep kills it HERE
06:24:03  tmp=3.9G   mem_avail=2449MB
06:24:18  tmp=3.9G   mem_avail=1865MB
06:24:33  tmp=3.9G   mem_avail=1350MB
06:24:48  tmp=3.9G   mem_avail=101MB    ← ~100 MB from the OOM killer
06:25:49  tmp=16K    mem_avail=2359MB   ← completed; `finally` ran
```

Three findings, and the third changes the shape of this change:

1. **The timeout is confirmed as the dominant cause.** The backup needs ~5.5
   minutes and is given 60 seconds — it is killed at ~1.4 GB of staging, which
   is exactly the orphan size observed in the wild.
2. **Staging peaks at 3.9 GB for a 1.3 GB result** — the ~3× amplification the
   Non-Goals describe (`envelope/` + `envelope.tar` + `.enc`), now measured.
3. **`MemAvailable` fell to ~100 MB during the encryption phase — and this
   does NOT mean what it looks like.** Retracted after checking; recorded here
   because the retraction is more useful than the claim.

   `encryptFileToFile` is `createReadStream → createCipheriv →
   createWriteStream` through `pipeline()`: constant memory, plaintext never
   resident. The Jul 31 OOM cited as corroboration was at 22:24 UTC and the
   streaming fix (`08f572bc`) was committed at 22:53 UTC — **29 minutes
   later** — so that OOM was the old string-based path (`Buffer → base64 → hex
   → JSON`, ~6.9 GB live for a 774 MB artifact) that the fix cured, and is
   evidence *for* the current code, not against it.

   `MemAvailable` is not process memory. Writing ~3.9 GB of staging through
   the page cache on a 3.7 GB box drives it down as dirty pages accumulate;
   the kernel writes back and reclaims, which is exactly what happened
   (~2.9 GB available immediately after, unchanged since). The measurement
   that would settle it is the backup process's **RSS**, which was not taken.
   Tracked as #593, severity low.

The sequencing constraint this produced is still right, but rests on a weaker
and sufficient argument: **the reaper is kill-mode agnostic by construction.**
It reclaims by pid liveness, not by knowing why a process died, so it covers a
timeout, an OOM, an operator's Ctrl-C, and a host reboot identically. Shipping
the timeout change first would narrow one kill mode while leaving every other
one uncovered, for no gain — group 2 costs nothing to sequence ahead of group
1, so it should be.

**`statfs` availability** → `node:fs.statfs` is present in the Bun version
celilo already runs on; verify in the first task rather than discovering it at
deploy.

**The disk monitor is added but never scheduled** → This is exactly how the
gap existed: `backups` is *already* in `SCHEDULABLE_BUILTIN_CHECKS` and simply
was never scheduled on celilo-mgr, which is why four days of zero forgejo
backups went unseen. Shipping the check is not the deliverable; the monitor
existing on celilo-mgr with an escalation policy is. Both are tasks.

## Migration Plan

1. Ship via `@celilo/cli` — this is all backend code, no module republish, no
   capability change. `.deb` → apt → `apt upgrade` on celilo-mgr.
2. First sweep after upgrade reclaims any staging accumulated in the interim,
   with no operator action.
3. `celilo monitor add disk_space --interval 15m`; assign an escalation policy.
4. `celilo monitor add backups --interval 1h` — needs no code from this change
   and closes the gap that hid the forgejo failures.
5. Verify by the real signal, not by the run: `df -h /` stable across several
   ticks, `celilo backup list` showing a *completed* forgejo backup, and
   `celilo monitor list` showing both new monitors.

**Rollback.** Revert the CLI version. The reaper only deletes reclaimable
staging and writes no schema, so nothing needs undoing; the subscriber's
`timeoutMs`/`max_attempts` are re-upserted from code on the next registration.
