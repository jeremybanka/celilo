---
---

Bundle Forgejo's binary in the forgejo module package so a redeploy no longer
depends on codeberg.org being reachable (celilo#733). Module-only change —
`modules/forgejo` ships via the celilo registry (manifest.yml 0.3.7 → 0.4.0),
not npm, so no workspace package is released here.
