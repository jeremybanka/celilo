---
---

fix(ci): build the Forgejo release payload with node, not jq

The release step JSON-escaped the CHANGELOG body with `jq -Rs .`, but the job
runs in node:20-bookworm, which has no jq. It died with "jq: not found" and then
curl 422 — the request was fine, the -d body was malformed.

Build the whole payload in node instead (guaranteed present in this image), so
the CHANGELOG text never passes through shell quoting either.

Empty changeset: CI-only, no package release.
