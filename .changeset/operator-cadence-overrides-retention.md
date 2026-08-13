---
'@celilo/cli': minor
---

Backup retention is now the operator's to set, per dimension:
`celilo module config set <module> backup_retention_count <n>` and
`backup_retention_max_age_days <n>`, each overriding whatever the module's manifest
suggests and each removable with `module config unset`. `celilo module status` shows
both dimensions with their source.

An unset dimension is **unbounded**, never a default bound. `backup.retention` is an
optional manifest block, so a module that omits it prunes nothing today — its inner
`count: 7` / `max_age_days: 30` defaults never apply. Had setting one dimension let the
other fall back to those defaults, an operator asking to keep 3 copies would have
silently armed a 30-day deletion on a module that had been keeping everything.

The four sites that read `manifest.backup.retention` directly — the backup sweep,
`backup create`, and `backup prune` twice — now resolve through one accessor. That
duplication is the same shape that let the schedule readers drift apart.
