---
'@celilo/cli': patch
---

fix(alerting): stop reporting the management server as unreachable

`machines_reachable` SSH-probed every machine including the local box at
127.0.0.1, where celilo holds no key for itself — a permanently firing critical
alert on an unsuppressible monitor. The probe now short-circuits for the local
machine, and the logic lives in one place instead of two copies.
