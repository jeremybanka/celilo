---
---

Module-only change: fixes the missing `rpcEndpoint` import that made signal's
`notification` capability fail to load, so no alert could ever be delivered
(#450). Releases no workspace package.
