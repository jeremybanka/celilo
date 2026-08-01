---
---

Fix e2e Docker networks leaking on the failure path (#508). No package release:
`@celilo/e2e` is in `.changeset/config.json`'s `ignore` list, so its version is
bumped by hand (0.10.1 → 0.10.2) rather than named here — naming an ignored
package in a changeset breaks the release workflow.
