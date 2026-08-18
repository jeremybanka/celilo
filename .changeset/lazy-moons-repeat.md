---
---

E2E fixture and CLAUDE.md only — no package release. Sets `upstream_dns` in the
caddy-internal container-service suite, which celilo#912 turns red because that
suite was passing only while the aspect failed to reach its host.
