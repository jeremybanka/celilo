---
'@celilo/event-bus': minor
'@celilo/cli': patch
---

fix(db): the celilo db client waits for a lock instead of dying on it (#798)

`createDbClient` opened SQLite with no busy timeout and switched to WAL with no
retry, so any command that ran while a deploy still held the database failed
outright: `SQLITE_BUSY_RECOVERY: database is locked`. Seen in the wild as
`module show-config` dying immediately after a `module deploy` finished.

`@celilo/event-bus` had already measured and solved this race. Its
`ensureWalMode` moves to `@celilo/event-bus/wal` (new subpath export) so the
CLI uses that one copy rather than a second, subtly different version — the
retry matters because `busy_timeout` does **not** cover a `journal_mode`
transition.
