---
'@celilo/cli': patch
---

fix(alerting): account for undelivered alerts instead of dropping them silently

`alerts sweep` reported `0 notified` whether nothing needed sending, escalation
declined, delivery failed, or no policy was assigned. The sweep now counts
skips by reason and prints `failed`, `deferred` and `no-policy`, so a page that
did not arrive can be diagnosed.
