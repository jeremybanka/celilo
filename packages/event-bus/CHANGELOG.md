# @celilo/event-bus

## 0.1.10

### Patch Changes

- c8142dc: Make `applySchema` safe for concurrent openers of a brand-new database (#552).

  Two independent races fired when two processes opened the same fresh bus db,
  which reddened unrelated PRs at random and went green on re-run:

  1. **Seed race.** The code read `schema_version` and inserted when it found no
     row. Both processes saw none, both inserted, and the loser died with
     `UNIQUE constraint failed: schema_version.version`. Now seeds with
     `INSERT OR IGNORE` and verifies afterwards, so the version check covers the
     seeded and pre-existing cases identically instead of branching on which
     happened.

  2. **WAL race.** Converting a rollback-journal db to WAL takes an exclusive
     lock, so the second opener got `SQLITE_BUSY` from
     `PRAGMA journal_mode = WAL`. Now reads the current mode first, skips the
     write when it is already `wal`, and retries the conversion with a bounded
     backoff — treating "another process converted it" as success.

  Note for anyone revisiting this: moving `PRAGMA busy_timeout` above the
  `journal_mode` line looks like the fix and is a no-op. `busy_timeout` does not
  apply to journal_mode transitions — measured at 2000ms, the conversion still
  throws.

  Both races are first-creation-only. A live bus db already exists and is already
  WAL, so this was a test-isolation and CI-reliability defect rather than a fleet
  risk.

## 0.1.9

### Patch Changes

- b6cd442: Fix the registry-poll CD job never running on the management host.

  The dispatcher spawns a subprocess handler as `<handler> <event_id>`, so
  celilo-mgmt's `handler: celilo module upgrade` arrived as `celilo module upgrade
<event_id>` — the event id landed in the optional module-name slot and every
  15m tick died with "Module not found: 5517". `celilo module upgrade` now takes
  an explicit `--poll` flag (the subscription uses it) so the CD poll is immune to
  the appended argument.

  Also: a failed handler's delivery now records the stdout tail when stderr is
  empty. The celilo CLI reports errors on stdout, so failures were being stored as
  a bare "handler exited with code 1" with no cause — which is why a handler
  failing identically every 15m looked like one that never ran.

  `auto_upgrade` / `upgrade_policy` are operator config only
  (`celilo module config set <module> auto_upgrade true`). The manifest-default
  branches read keys that the `.strict()` manifest schema can never accept, so
  they were dead code and are gone.
