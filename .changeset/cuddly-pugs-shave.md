---
'@celilo/event-bus': minor
'@celilo/core': minor
'@celilo/cli': minor
---

Surface failed/abandoned bus deliveries, and make doctor's count a real count (celilo#623)

`celilo events list-failed [--subscriber NAME] [--limit N]` lists what failed,
who it was for, and why — subscriber, event type, attempts, finish time, error —
alongside a true `total` and a per-subscriber breakdown. `failedDeliveries` had
exactly one caller (the doctor) and no operator surface at all.

`bus.failedDeliveryTotals()` is a real COUNT. Doctor reported
`failedDeliveries({ limit: 50 }).length`, which saturates at the limit: it
printed a literal `50` on celilo-mgr that meant "at least 50" and read as an
exact count. The line now says `total`, dates the newest failure, and labels the
sample as one example rather than the whole story.

`serializeError` no longer stringifies an error-shaped object into
`{"message":"[object Object]"}`; `describeError` unwraps the rows already stored
that way, which live for the 90-day failed-delivery retention.
