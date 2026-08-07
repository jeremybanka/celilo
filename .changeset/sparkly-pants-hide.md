---
'@celilo/cli': patch
---

Resolve abandoned backup records independently of whether their staging survived.

The backup sweep marked a killed backup's record `failed` only as a side effect
of reclaiming that record's staging directory. A record whose staging was
already gone was never visited and stayed `in_progress` forever — 107 of them on
celilo-mgr, the oldest from June, none reachable by the reaper because their
directories had been cleared by hand during the incident.

Not an edge case: `/tmp` is declared `D` in tmpfiles.d, so any backup killed
before a reboot loses its staging and becomes permanently unresolvable under the
coupled design.

Reclaiming disk and correcting records are now two obligations that share a
predicate rather than one obligation with two effects. `resolveAbandonedBackups`
walks every `in_progress` record and calls the same `reclaimReason` the reaper
uses, so the TTL-versus-pid-reuse reasoning still has exactly one home. Records
predating the `pid` column resolve on age alone instead of lingering.
