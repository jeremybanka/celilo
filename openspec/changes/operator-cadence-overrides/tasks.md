Task groups 1-5 are PR 1 (cadence), 6 is PR 2 (retention), 7-8 is PR 3
(monitors + migrate). Each group ends with the gates green.

## 1. The shared cadence type

- [x] 1.1 Add a `Cadence` type and `parseCadence(value)` accepting named periods
      (`hourly`/`daily`/`weekly`/`monthly`), durations (`<int><m|h|d>`) and
      `manual`, normalising to minutes; reuse `parseIntervalMinutes`
      (`manifest/schema.ts:292`) for the duration half
- [x] 1.2 Add a `cadenceSchema({ floorMinutes })` Zod schema that rejects
      unparseable values and values below the floor, with an error naming the
      permitted forms and the finest servable cadence
- [x] 1.3 Export the two sweep ticks as the floor sources (backup sweep 1h,
      alerting sweep) and derive `MONITOR_INTERVAL_FLOOR_MINUTES` from the
      alerting tick rather than stating it
- [x] 1.4 Unit tests: every named period equals its duration equivalent; `manual`;
      rejection of malformed values, zero/negative, and below-floor; a changed
      tick moves the floor

## 2. Framework config keys

- [x] 2.1 Widen `FRAMEWORK_CONFIG_KEYS` (`cli/commands/module-config.ts:37`) to
      `{ schema: ZodType, why: string }`, carrying the existing `auto_upgrade` and
      `upgrade_policy` rationale over verbatim
- [x] 2.2 Rewrite `validateFrameworkConfigValue` against the schema, preserving
      the "refused rather than coerced, because readers fail open" wording in the
      error
- [x] 2.3 Add `backup_schedule` and `health_check_interval` keys using
      `cadenceSchema` with their respective floors
- [x] 2.4 Verify the existing `module-config.test.ts` framework-key tests pass
      unchanged — they assert rejection of bad values for the two safety controls
- [x] 2.5 Add `celilo module config unset <module> <key>` wired to the existing
      `deleteModuleConfig` (`services/module-config.ts:115`); unsetting an absent
      key reports "no override set" and exits successfully
- [x] 2.6 Register `module config unset` in `packages/core/src/command-registry.ts`
      and confirm the MCP tool is generated from it
- [x] 2.7 Add framework config keys to `cli/completion.ts` config-key completion,
      which today offers manifest-declared variables only (so `auto_upgrade` and
      `upgrade_policy` are not completable either); run `bun run test:completion`
- [ ] 2.8 Regenerate and install the zsh completion via
      `apps/celilo/completions/install-zsh-completion.sh`

## 3. Backup cadence resolves at read time

- [x] 3.1 Change `effectiveBackupSchedule` to `(manifest, override)` and **delete**
      the one-argument form so the compiler enumerates all four readers (Rule 3.9)
- [x] 3.2 Resolve the override at the four deps-construction sites:
      `services/audit/backup-source.ts:41`, `cli/commands/system-update.ts:565`
      and `:794`, `cli/commands/backup-sweep.ts:85`
- [x] 3.3 Unit tests for the accessor: override wins; manifest fallback; documented
      default when neither; `manual` from either source
- [x] 3.4 Integration test: set an override, confirm the sweep and the audit both
      resolve to it

## 4. Backup staleness

- [x] 4.1 Replace `SCHEDULE_THRESHOLDS` (`services/audit/backups.ts:60`) with
      `threshold = cadence + max(1h, cadence × 0.1)`
- [x] 4.2 Move the `manual` short-circuit **before** the never-backed-up check so
      an opted-out module raises no `backup_missing`
- [x] 4.3 Change `isBackupDue` (`services/backup-create.ts:224`) to measure from
      `completedAt`, matching `backup-source.ts:31`
- [x] 4.4 Unit tests: the four documented threshold values (2h / 26.4h / 7.7d /
      33d); a custom duration gets a defined threshold; `manual` raises neither
      finding; a never-backed-up non-manual module still raises `backup_missing`
- [x] 4.5 Unit test asserting the run path and the audit path resolve the same
      cadence and measure from the same column — the drift this change fixes

## 5. Display

- [x] 5.1 Show effective-vs-suggested for backup cadence in
      `cli/commands/module-status.ts`, marking the source and naming the manifest's
      suggestion when overridden
- [x] 5.2 Integration test asserting both the overridden and un-overridden forms,
      stripping clack's `│  ` prefix and ANSI codes before matching

## 6. Retention

- [x] 6.1 Add `effectiveBackupRetention(manifest, override)` resolving each
      dimension independently: override, then manifest, then **unbounded** — never
      a default bound; both unbounded returns "prune nothing"
- [x] 6.2 Replace the four duplicated manifest reads with the accessor:
      `backup-sweep.ts:90`, `backup-create.ts:81`, `backup-prune.ts:40` and `:67`
- [x] 6.3 Add `backup_retention_count` and `backup_retention_max_age_days` framework
      keys (positive integers)
- [x] 6.4 Unit tests: setting one dimension leaves the other unbounded on a module
      whose manifest declares no retention (the data-loss trap); per-dimension
      merge with a manifest that declares both; neither bounded prunes nothing
- [x] 6.5 Extend the `module status` display to retention, showing "none" when both
      dimensions are unbounded

## 7. Health-check cadence

- [x] 7.1 Add `effectiveHealthCheckCadence(manifest, override)`
- [x] 7.2 Change the alerting sweep (`services/alerting/sweep.ts:37`) to resolve a
      `module_hook` monitor's cadence through the accessor instead of reading
      `monitors.intervalMinutes`
- [x] 7.3 Treat an effective cadence of `manual` as not-watched, and resolve live
      alerts on transition to `manual` the way `setMonitorEnabled` does
      (`services/alerting/monitors.ts:102-127`)
- [x] 7.4 Remove the write-time seeding guard at `services/alerting/monitors.ts:81`
      so a corrected manifest reaches un-overridden installs; a `module_hook` row
      still exists to carry severity, escalation policy and `lastRunAt`
- [x] 7.5 Exclude `manual` modules from the health-coverage finding
- [x] 7.6 Document on the schema that `monitors.intervalMinutes` and
      `monitors.enabled` are `builtin_check`-only, and add a test asserting a
      `module_hook` row's stored values are not consulted
- [x] 7.7 Extend the `module status` display to health-check cadence
- [x] 7.8 Unit tests: override wins; corrected manifest reaches an un-overridden
      module; `manual` stops scheduling and resolves alerts; unsetting resumes

## 8. Monitor commands and migration

- [x] 8.1 Add `celilo monitor set-interval <check> <cadence>` with an
      `updateMonitorInterval` alongside `setMonitorEnabled`, registered in the
      command registry
- [x] 8.2 Refuse `module_hook` targets from `set-interval`, `enable` and `disable`,
      naming `module config set <m> health_check_interval`
- [x] 8.3 Apply the derived floor to `monitor add`, which validates only
      well-formedness today
- [x] 8.4 Add the idempotent `celilo system migrate` step: write
      `health_check_interval` for `module_hook` monitors whose cadence differs from
      their manifest's suggestion, and `manual` for disabled ones; write only where
      no override exists
- [x] 8.5 Test the migrate step: a diverging cadence is carried over, a disabled
      monitor becomes `manual`, a matching cadence writes nothing, and a second run
      changes nothing
- [x] 8.6 Integration test for the refusals and for `monitor set-interval` on a
      built-in check preserving its alert history

## 9. Documentation and gates

- [x] 9.1 Update `apps/celilo/CELILO_SUBSYSTEMS.md`: the cadence accessors, the
      framework config keys, `module config unset`, `monitor set-interval`, and the
      `builtin_check`-only meaning of `monitors.intervalMinutes`/`enabled`
- [x] 9.2 Note the four staleness threshold changes in the changeset so the
      behaviour shift appears in the release notes
- [x] 9.3 Add a changeset for `@celilo/cli` (minor — new operator surface,
      backward compatible) after reading `.changeset/config.json`'s `ignore` list
- [x] 9.4 Run the full gates from the repo root: `bun run test`,
      `bunx biome check .`, `bun run check:typecheck`, `bun run check:modules`
- [ ] 9.5 Run `cele2e run --all` — this touches the deploy flow, the capability
      system and module lifecycle
