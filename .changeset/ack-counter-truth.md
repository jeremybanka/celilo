---
"@celilo/cli": patch
---

Stop reporting an acknowledgement that did not happen.

`pollInbound` incremented `report.acked` next to `acknowledgeAlert()` rather
than observing its result. That call returns null when the alert a token names
no longer exists, so a reply could report `1 acked` while every alert still read
`ackedBy: null` — observed live on the fleet.

A token whose target is gone is now reported as `stale_target` in `unheard`,
counted as not acknowledged, and broadcasts nothing. The token is still
consumed, so a dead target cannot leave it replayable.
