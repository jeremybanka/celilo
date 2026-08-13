---
'@celilo/cli': minor
---

Per-module backup cadence is now the operator's to set. `celilo module config set
<module> backup_schedule <cadence>` overrides whatever the module's manifest suggests,
`celilo module config unset <module> backup_schedule` returns it to following the
manifest, and `celilo module status` shows both the value in effect and where it came
from. A cadence is a named period (`hourly`, `daily`, `weekly`, `monthly`), a duration
(`6h`, `90m`, `3d`), or `manual` to opt out; anything finer than the hourly backup sweep
is refused rather than accepted and silently never served. Both commands are reachable
over MCP with no new tools.

Resolution happens at read time, so a corrected manifest now reaches every install that
has not overridden it.

**Behaviour change — backup staleness alerts shift.** The threshold table is replaced by
`cadence + max(1h, cadence × 0.1)`, because a table cannot answer for a custom duration.
On modules nobody has overridden: `hourly` unchanged at 2h, `daily` 25h → 26.4h (later),
`weekly` 8d → 7.7d (**earlier** — the only direction that can page sooner, by ~7h), and
`monthly` 32d → 33d (later).

Two fixes ride along. A module whose cadence is `manual` no longer raises a
`backup_missing` finding forever — the only remediation offered was the very thing the
operator declined. And the run path and the alert path now measure backup age from the
same column (`backups.completedAt`); the run path measured from `startedAt`, so the two
disagreed by however long the backup itself took.
