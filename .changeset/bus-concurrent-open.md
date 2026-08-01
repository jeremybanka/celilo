---
'@celilo/event-bus': patch
---

Make `applySchema` safe for concurrent openers of a brand-new database (#552).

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
