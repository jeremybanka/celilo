---
---

Release-config and docs change: `@celilo/e2e` rejoins the changesets release.
No package source changes here, so no release is declared — the next release
picks up whatever version `packages/e2e/package.json` carries and publishes it,
which is exactly the drift this unblocks.
