---
'@celilo/cli': patch
---

Write consumer `@celilo/*` pins during the version phase from workspace versions,
so the release publish never dirties the tree it is about to publish from (#399).
Adds a no-downgrade guard so the publish-phase pass cannot walk newer pins back.
