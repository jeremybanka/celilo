---
'@celilo/cli': minor
---

Reclaim backup staging independently of how the backup process ends, and give
the scheduled sweep a budget that fits the work.

The sweep inherited the event bus's 60s default timeout against a forgejo backup
that needs ~5.5 minutes, so the dispatcher SIGTERMed it mid-encrypt every time —
and `backup-create.ts` cleans up in a `finally`, which a signal never runs. With
`max_attempts: 3` that stranded three staging directories an hour: 27 GB in 5.7
hours on celilo-mgr, while the forge went five days with no usable backup.

- New `services/backup-staging.ts` reaps staging whose owner is provably gone —
  record absent, record terminal, pid dead, or past a 6h TTL. Kill-mode
  agnostic by construction, so it covers a timeout, an OOM, a Ctrl-C and a
  reboot alike. A live backup is always kept; an unrecognised name is ignored.
- The sweep states `timeoutMs` (4h) and `maxAttempts` (1) explicitly instead of
  inheriting the bus defaults, and now runs the reaper before creating staging
  of its own.
- `celilo system migrate` arms the sweep subscriber, so a corrected budget
  reaches an existing fleet on apt upgrade rather than waiting for some module
  to be touched.
- A backup reclaimed while still claiming `in_progress` is marked failed, so
  `celilo backup list` stops showing phantom in-flight backups and the freshness
  audit cannot read a dead attempt as a fresh backup.

Adds a nullable `backups.pid` column (migration 0019).
