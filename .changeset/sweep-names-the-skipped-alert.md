---
'@celilo/cli': patch
---

`alerts sweep` names which alert each undelivered notification belongs to
(celilo#450).

The sweep already reported *why* escalation declined, as counts by reason
(`within_grace×2`). It did not say which alert each count referred to, so an
operator asking "why was I not paged for *this* alert" still could not answer it
from the output — the same gap `noPolicy` was already fixed for, and the same
reason the reason is reported at all.

`SweepReport.skipped` becomes a list of `{ alertKey, reason }` rather than a
count per reason. The aggregate line is unchanged; the counts are derived at
render time so there is one source for both, and each skipped alert is now named
beneath it.
