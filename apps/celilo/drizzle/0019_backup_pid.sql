-- Record which process owns a backup's staging directory.
--
-- `backup-create.ts` assembles every envelope under `/tmp/celilo-backup-<id>`
-- and removes it in a `finally`. A `finally` does not run when the process is
-- killed by a signal — a dispatcher timeout, an OOM, a reboot — and those are
-- exactly the cases that strand the largest directories. On celilo-mgr the
-- scheduled sweep was killed at 60s against a backup needing ~5.5 minutes,
-- three times an hour, stranding 27 GB in under six hours.
--
-- Reclamation therefore cannot depend on how a backup ends. The staging reaper
-- (services/backup-staging.ts) asks "is anyone still using this directory?"
-- instead, and this column is what lets it answer: the directory names its
-- record, and the record names its process.
--
-- Nullable on purpose. Rows written before this column exists have no pid; the
-- reaper keeps their staging until the TTL expires rather than guessing.

ALTER TABLE `backups` ADD `pid` integer;
