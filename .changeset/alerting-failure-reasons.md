---
'@celilo/cli': patch
---

fix(alerting): report WHY a delivery failed, not just that it did

`alerts sweep` counted failed deliveries without carrying the error. The
transport is resolved lazily inside the send, so a capability that will not load
leaves no record anywhere else — nothing reaches the transport's own logs. The
sweep now prints the message per alert.
