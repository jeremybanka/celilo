## Context

See proposal.md — Why. The relevant current state:

- `module_configs` (`apps/celilo/src/db/schema.ts:116`) is the only generic
  per-installed-module operator key/value store: unique on `(module_id, key)`,
  cascading on module removal. Nothing deletes rows on `module update`, and
  `backup-create.ts` archives them into backup envelopes while
  `backup-restore.ts` restores them.
- `FRAMEWORK_CONFIG_KEYS` (`apps/celilo/src/cli/commands/module-config.ts:37`) is
  an existing escape hatch: keys every module accepts whether or not its manifest
  declares them, currently `auto_upgrade` and `upgrade_policy`. Its header comment
  already frames these as "how celilo TREATS a module, not how the module
  configures itself" and argues at length why gating them on `variables.owns` had
  it backwards.
- `effectiveBackupSchedule(manifest)` (`services/backup-schedule.ts:23`) is pure
  over a manifest and is called from four sites, one of which
  (`services/audit/backups.ts`) is a pure function with no database handle.
- Retention has no accessor at all: four sites read `manifest.backup.retention`
  directly (`backup-sweep.ts:90`, `backup-create.ts:81`, `backup-prune.ts:40` and
  `:67`).
- Monitor cadence resolves at write time via one guard
  (`services/alerting/monitors.ts:81`): if a row exists, the manifest is ignored
  forever. Nothing writes `monitors.intervalMinutes` after the insert.
- MCP tools are generated from the command registry
  (`packages/mcp/src/tools-from-registry.ts:71`), so any CLI leaf is an MCP tool
  with no extra work.
- The backup sweep runs on `timer.tick.1h`; the alerting sweep on
  `timer.tick.5m`.

## Goals / Non-Goals

**Goals:**

- One storage, one resolution model, one type, one operator surface for every
  per-module cadence.
- No database migration.
- A manifest correction reaches every un-overridden install.
- The compiler, not a reviewer, finds every reader that needs updating.

**Non-Goals:**

- Dissolving `module_hook` monitors entirely. Moving `severity` and
  `escalationPolicyId` off the monitor row would require a synthetic monitor
  identity for `alerts.monitorId`, `monitor_runs.monitorId` and
  `suppression_windows`. Those fields have no manifest suggestion to reconcile,
  so read-time resolution buys nothing for them.
- Cron expressions. See proposal.md — Out of scope.
- Changing which modules are eligible for backup or health checking.

## Decisions

### D1: Overrides live in `module_configs` as framework config keys

**Chosen:** add `backup_schedule`, `backup_retention_count`,
`backup_retention_max_age_days` and `health_check_interval` to
`FRAMEWORK_CONFIG_KEYS`.

Everything the feature needs already holds for that table: manifest-independent
by construction, unaffected by `module update`, already archived and restored with
the module's backups, already exposed through `module config set`/`get` on both
CLI and MCP. A new column on `modules` (the `paused_at` precedent) or a dedicated
`backup_schedules` table would need a migration and new commands to buy none of
those properties.

The header comment on `FRAMEWORK_CONFIG_KEYS` already describes this exact
category of key, so this is using an existing concept rather than introducing one.

**Alternative rejected — split storage with a unified surface** ("L1"): keep the
health-check cadence on the monitor row and route `module config set
health_check_interval` to write it. Smaller diff, one operator surface, but it
leaves the write-time/read-time asymmetry intact — which is the substance of the
problem, not its presentation.

### D2: Every cadence resolves at read time through one accessor

`effectiveBackupSchedule(manifest, override)`, a new
`effectiveBackupRetention(manifest, override)`, and
`effectiveHealthCheckCadence(manifest, override)`.

The one-argument form of `effectiveBackupSchedule` is **deleted**, not kept as an
overload (Rule 3.9). Leaving it would let every un-updated call site compile clean
while silently ignoring overrides — the class of bug the file's own header comment
was written to prevent, and the exact failure mode described in CLAUDE.md's
`PROVISIONAL` section for this same function.

Retention gets an accessor before it gets an override. Four duplicated manifest
reads is the condition that let the schedule readers drift below the shared
accessor (see D6); adding a fifth reader to that shape would be knowingly
repeating it.

**Alternative rejected — resolve at write time** (the current monitor model, seed
once and never reconsult): cheaper to read and needs no accessor threading, but a
corrected manifest can never reach an existing install. That is a silent failure
with no operator-visible symptom, and it is already latent in monitors today.

### D3: One cadence type, accepting words or durations

```
Cadence = { minutes: number } | 'manual'

parseCadence('daily')  -> 1440      named periods: hourly|daily|weekly|monthly
parseCadence('6h')     -> 360       durations: <positive int><m|h|d>
parseCadence('manual') -> 'manual'
```

The duration half reuses `parseIntervalMinutes` (`manifest/schema.ts:292`).
Named periods keep every existing manifest valid, and normalising both to minutes
means one parser, one validator, one floor rule and one error message for all
three cadences.

Accepting only the enum for backups would mean deliberately rejecting `6h` — a
value the parser already understands and the sweep can already serve — which is
hard to justify in an error message. The custom cadence the operator originally
asked for falls out of the shared type at no extra cost.

`monthly` normalises to 30 days, matching today's `SCHEDULE_INTERVALS`; no
calendar-month semantics are introduced or lost.

### D4: The floor is derived from the sweep's tick

Each cadence key declares which sweep acts on it; the minimum accepted value is
that sweep's tick. Backups are floored at 1h, health checks at the alerting tick.

This is not a judgement about what cadence is sensible — a 1-minute backup is
permitted the moment a 1-minute tick can serve it. It is the same argument as
rejecting rather than coercing a typo: accepting a cadence the scheduler cannot
serve leaves the operator believing they configured something that silently never
happens.

Deriving it means `MONITOR_INTERVAL_FLOOR_MINUTES = 5` stops being a hand-written
constant that someone must remember to edit when the tick changes.

### D5: `FRAMEWORK_CONFIG_KEYS` values become schema + rationale

```ts
{ schema: ZodType, why: string }
```

A string allowlist cannot express a positive integer (retention) or a cadence
(word-or-duration), so the value type has to widen regardless; Zod is the repo
standard (Rule 3.7) and deletes the hand-rolled `allowed.includes(value)`.

The `why` string is carried per key rather than derived from Zod's error. The
current message's substance — that the value was *refused rather than coerced*,
because readers fail open toward the permissive default — is the whole reason the
validation exists, and Zod's default error does not say it.

### D6: Both age measurements move to the same column

`isBackupDue` measures from `backups.startedAt` (`backup-create.ts:224`); the
freshness audit measures from `completedAt` (`backup-source.ts:31`). Both move to
`completedAt`: a backup that started but never completed is not a backup, and the
audit's choice is the correct one.

This is a pre-existing defect independent of the feature, folded in because it
lives in the two files being changed and because it is the same "two readers
disagree" failure the shared accessor exists to prevent — the accessor held where
it was looking and the drift moved into the interval tables underneath it.

Note the related sloppiness at `backup-create.ts:217-220`: `listBackups({limit: 1})`
then filtering for `completed` means a newest row that is `failed` or `in_progress`
makes the module read as due. That errs toward backing up more often and is left
as-is.

### D7: Staleness becomes a formula

`threshold = cadence + max(1h, cadence × 0.1)`.

A lookup table cannot answer for `6h`. The four existing values are not a formula
in disguise — `hourly` gets 100% grace, `daily` 4%, `weekly` 14%, `monthly` 7%,
which nobody designed as a family — so any formula shifts them:

| cadence | today | formula | change |
|---|---|---|---|
| hourly | 2h | 2h | none |
| daily | 25h | 26.4h | alerts 1.4h later |
| weekly | 8d | 7.7d | **alerts ~7h earlier** |
| monthly | 32d | 33d | alerts 1d later |

`weekly` is the only row that can produce a new alert on a currently quiet fleet,
for a module whose last backup sits between 7.7 and 8 days old.

**Alternative rejected — keep the table for the four words, formula only for
custom durations:** zero behaviour change for anyone who has not opted in, at the
cost of two grace paths forever and preserving four arbitrary numbers by inertia
rather than by decision. Defensible; not chosen.

### D8: `intervalMinutes` and `enabled` become built-in-check-only

For `module_hook` rows the alerting sweep resolves both through the accessor. The
columns stay for `builtin_check` rows, which target audit checks with no module
and no manifest — nothing suggests their cadence, so the row is legitimately the
config.

This leaves two columns whose meaning depends on `kind`, which is a smell. It is
named here rather than discovered in review. The alternatives are worse: a
resolved value cached on the row is a duplicate that rots, and splitting the table
is the L3 refactor this design explicitly excludes.

The dividing line is stated positively: **read-time resolution exists only where a
manifest suggestion needs reconciling.** A manifest can suggest a cadence, and by
declaring a `health_check` hook it implicitly suggests "watch me." It says nothing
about severity or escalation policy, so those stay on the row.

### D9: `monitor` commands refuse module targets

`monitor set-interval` (new), `monitor enable` and `monitor disable` refuse a
`module_hook` target and name `module config set <m> health_check_interval`.

Without the refusal there are two ways to change one module's cadence and they
would disagree about what `module status` shows. The targets are disjoint in
practice — an operator has either a module or an audit check in hand — and an
explicit error teaches the model better than silence.

`monitor remove` is not added: `disable` already exists for built-in checks and
resolves live alerts on the way down.

### D10: `module config unset` is required, not optional

Without it an operator who once set a value can never return to following the
manifest, so D2's benefit evaporates for exactly the operators who engaged with
the feature. `deleteModuleConfig` already exists in the service layer with no CLI
surface.

Unsetting an absent key reports that nothing was set and exits successfully —
`unset` is a statement about the desired end state, and failing on an already-clean
state makes it unusable from any script that cannot first check.

## Risks / Trade-offs

**Staleness alerts shift on un-overridden modules (D7)** → the four deltas are
stated in the proposal and in the change's release note; `weekly` is the only
direction that can page sooner, and by ~7h against an 8d threshold.

**`monitors.intervalMinutes` / `enabled` become kind-dependent (D8)** → documented
on the schema and in `CELILO_SUBSYSTEMS.md`; a unit test asserts a `module_hook`
row's stored values are not consulted, so a future reader that reintroduces the
dependency fails rather than silently regresses.

**Deleting the one-argument `effectiveBackupSchedule` touches four call sites at
once (D2)** → that is the point; the compiler enumerates them. The risk is a
reader reached by neither the compiler nor a test, which is why the accessor's
own tests cover override-wins, manifest-fallback and default separately.

**Widening `FRAMEWORK_CONFIG_KEYS`' value type touches `auto_upgrade` and
`upgrade_policy` (D5)** → both are safety controls whose readers fail open. Their
existing tests assert rejection of bad values; those tests must pass unchanged
before and after the type change, and the `why` text for both is carried over
verbatim rather than rewritten.

**`health_check_interval: manual` overlaps `monitor disable` (D9)** → the refusal
makes the overlap an error rather than a silent divergence. Existing disabled
`module_hook` monitors need their disabled state carried into an override at
migrate time, or an operator's prior `monitor disable` silently reverses.

**A module could be backed up more often than its data warrants** → cadence has a
floor but no ceiling, and the operator setting it is the person paying for the
storage. Retention is the control for the consequence, and it is in this change.

## Migration Plan

No schema migration. Two data steps run from `celilo system migrate`, which the
`.deb` postinst already invokes on every apt upgrade:

1. For every `module_hook` monitor whose `intervalMinutes` differs from what its
   module's manifest suggests, write the equivalent `health_check_interval`
   override. Without this, an operator's existing cadence silently reverts to the
   manifest's suggestion on upgrade.
2. For every disabled `module_hook` monitor, write `health_check_interval: manual`.
   Without this, a module the operator deliberately stopped watching starts being
   watched again.

Both are idempotent: they write an override only where none exists.

Rollback is the previous `.deb`. Override rows written by step 1 or 2 are inert to
older code, which reads the monitor row — so a rollback restores the prior
behaviour exactly, and rolling forward again finds the overrides already present.

## Open Questions

None. The two questions that would have changed the specs — whether the staleness
shift is acceptable, and whether `manual` means "stop watching" — were settled
before this was written.
