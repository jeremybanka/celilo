---
---

Fetch and verify forgejo's binary checksum only when the binary was actually downloaded
(forgejo 0.3.8, celilo#733). Previously both ran unconditionally, so every deploy — including
a no-op redeploy installing nothing — required codeberg.org to be reachable. Module-only
change, no package release.
