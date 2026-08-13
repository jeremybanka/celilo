## Why

A module manifest declares how often celilo should back the module up
(`backup.schedule`), how many copies to keep (`backup.retention`), and how often
to health-check it (`hooks.health_check.interval`). The module author is guessing
about a fleet they have never seen. The operator, who knows how much the data
churns and how much storage they have, cannot change any of it — a module that
ships `daily` is backed up daily forever, and retention is not overridable at
all.

Health checks are the partial exception, and the way they are partial is the
second problem. Their override is resolved at WRITE time: the monitor row is
seeded from the manifest at first deploy and then never touched again
(`services/alerting/monitors.ts:81`). That means an author who ships a corrected
interval never reaches an existing install, silently, with nothing an operator
can read to discover it — the same class of failure as a module going
un-backed-up. It is also unreachable in the other direction: nothing writes
`monitors.intervalMinutes` after the insert, so an operator's only way to
re-cadence a monitor today is raw SQL against `celilo.db`.

So celilo has three per-module cadences, two of which the operator cannot set,
one of which they can only set at creation, stored in two places, resolved at two
different times. This change makes all of them one thing.

## What Changes

- **`celilo module config set <module> <key> <value>` becomes the single surface
  for per-module policy**, joining the existing `auto_upgrade` and
  `upgrade_policy` framework keys with `backup_schedule`,
  `backup_retention_count`, `backup_retention_max_age_days`, and
  `health_check_interval`. All are reachable over MCP without new tools, since
  MCP tools are generated from the command registry.
- **New `celilo module config unset <module> <key>`** removes an override and
  returns the module to whatever its manifest suggests. Without this, an operator
  who once touched a knob can never return to following the manifest, and manifest
  fixes stop propagating to them permanently. The service function
  (`deleteModuleConfig`) already exists with no CLI surface.
- **Every cadence resolves at READ time** through an `effective*(manifest,
  override)` accessor: override wins, else the manifest's suggestion, else a
  documented default. A manifest fix therefore reaches every install that has not
  explicitly overridden.
- **One cadence type across all cadences.** A cadence accepts either a word
  (`hourly`, `daily`, `weekly`, `monthly`) or a duration (`6h`, `90m`, `3d`) and
  normalises to minutes; `manual` opts out. Existing manifests keep working
  unchanged. This is what makes the shared namespace real rather than one
  namespace holding two unrelated formats.
- **A cadence the scheduler cannot serve is rejected, not coerced.** The floor is
  derived from the relevant sweep's tick rather than hand-written, so it stays
  correct when a tick changes. Accepting an unservable cadence would leave the
  operator believing they configured something that silently never happens.
- **`health_check_interval: manual` means stop watching**, replacing
  `monitor enable`/`disable` for module targets and resolving live alerts on the
  way down.
- **`monitors.intervalMinutes` and `monitors.enabled` become built-in-check-only.**
  For `module_hook` rows both are resolved through the accessor instead. The
  alerting sweep resolves cadence the same way the backup sweep does.
- **New `celilo monitor set-interval <check> <cadence>`** for `builtin_check`
  monitors, which have no module and no manifest and therefore no suggestion to
  reconcile. It refuses `module_hook` targets and points at `module config set`.
  `monitor enable`/`disable` refuse module targets the same way.
- **`celilo module status` shows effective versus suggested** for every cadence.
  A raw config key does not tell an operator what the manifest said.
- **BREAKING (alerting behaviour, small):** the backup staleness threshold table
  is replaced by a formula, because a lookup table cannot answer for a custom
  duration. On modules nobody has overridden, staleness alerts shift: `hourly`
  unchanged at 2h, `daily` 25h → 26.4h (later), `weekly` 8d → 7.7d (**earlier**),
  `monthly` 32d → 33d (later). The `weekly` row is the only one that can produce a
  new alert on a currently quiet fleet.
- **`health_check_interval: manual` raises no health-coverage finding either**, for
  the same reason as the `backup_missing` fix below. The coverage check exists to
  catch blindness nobody chose; an opt-out is a recorded decision, visible in
  `module status` and removable, and a finding asking for the action the operator
  just declined can never be cleared.
- **Bug: `schedule: manual` no longer raises `backup_missing`.** The
  never-backed-up check fires before the manual check (`services/audit/backups.ts`),
  so a module explicitly opted out is reported forever with no operator action able
  to clear it. Nearly unreachable today because only authors can write `manual`;
  the first thing an operator will hit once they can.
- **Bug: the run path and the alert path measure backup age from different
  columns.** `isBackupDue` measures from `backups.startedAt`; the freshness audit
  measures from `completedAt`. The shared accessor prevented drift where it was
  looking and the drift moved into the interval tables underneath it.

## Capabilities

### New Capabilities
- `operator-cadence-overrides`: how a per-module cadence or retention policy is
  declared, overridden, resolved, validated, and displayed — the manifest as
  suggestion, the operator's `module_configs` row as override, resolution at read
  time, and the shared cadence type with its tick-derived floor.

### Modified Capabilities
- `module-health-checks`: the cadence requirement changes from "the operator's
  monitor row is the effective schedule" (write-time, seeded once) to read-time
  resolution against a `module_configs` override, and gains `manual` as the way to
  stop watching.
- `alerting`: a `module_hook` monitor no longer carries its own cadence or enabled
  state; both resolve through the accessor. `builtin_check` monitors are unchanged
  except for gaining an operator-reachable way to change their interval.

Backup cadence, retention and staleness have no existing spec — they are covered
entirely by the new capability rather than as a delta.

## Impact

**Code**

- `apps/celilo/src/cli/commands/module-config.ts` — `FRAMEWORK_CONFIG_KEYS` gains
  four keys and its value type widens from a string allowlist to a schema plus the
  "why we reject rather than coerce" rationale each key carries into its error.
- `apps/celilo/src/services/backup-schedule.ts` — `effectiveBackupSchedule` gains
  an override argument; the one-argument form is deleted so the compiler
  enumerates every reader (Rule 3.9).
- New `effectiveBackupRetention`, replacing four duplicated manifest reads
  (`backup-sweep.ts`, `backup-create.ts`, `backup-prune.ts` twice) — the same
  duplication that let the schedule readers drift.
- New shared cadence type and parser, reusing `parseIntervalMinutes`
  (`manifest/schema.ts`).
- `apps/celilo/src/services/audit/backups.ts` — threshold table becomes a formula;
  `manual` short-circuits before the never-backed-up check.
- `apps/celilo/src/services/backup-create.ts` — `isBackupDue` measures from the
  same column as the audit.
- `apps/celilo/src/services/alerting/sweep.ts`, `monitors.ts`, `deploy-hooks.ts` —
  cadence and enabled-ness resolve through the accessor for module rows.
- `apps/celilo/src/cli/commands/monitor.ts` — `set-interval`; module targets
  refused by `set-interval`/`enable`/`disable`.
- `apps/celilo/src/cli/commands/module-status.ts` — effective versus suggested.
- `packages/core/src/command-registry.ts` — `module config unset`,
  `monitor set-interval`.
- `apps/celilo/src/cli/completion.ts` — framework config keys are not completable
  today at all (`auto_upgrade` and `upgrade_policy` included); completion reads
  manifest-declared variables only.

**Data**

- No schema migration. One idempotent data step runs from `celilo system migrate`
  (already invoked by the `.deb` postinst on every apt upgrade): existing
  `module_hook` monitors whose cadence differs from their manifest's suggestion, and
  those an operator has disabled, get the equivalent override written. Without it an
  operator's existing cadence silently reverts to the manifest on upgrade, and a
  module they deliberately stopped watching starts being watched again.
- Overrides are rows in the existing `module_configs` table, unique
  on `(module_id, key)`, cascading on module removal. They survive `module update`
  because nothing deletes them, and they ride along in backups already
  (`backup-create.ts` archives module configs, `backup-restore.ts` restores them).
- `monitors.intervalMinutes` and `monitors.enabled` become meaningful for
  `builtin_check` rows only. No existing row changes value.

**Operators**

- Backup staleness alerting shifts by a few hours on un-overridden modules; see the
  four numbers above.
- `monitor enable`/`disable` stop accepting module targets and name the replacement.

**Out of scope**

- Monitor `severity` and `escalationPolicyId` stay on the monitor row. They have no
  manifest suggestion to reconcile, so read-time resolution buys nothing.
- Arbitrary cron expressions. The shared cadence type covers "every N units";
  "Sundays at 3am" would need a finer tick and would leave staleness thresholds
  undefinable.
- `celilo monitor remove`. `disable` already exists for built-in checks and resolves
  live alerts.
