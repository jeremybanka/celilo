---
---

CI only — no package release.

The release workflow re-read `apps/celilo/package.json` in three later steps, and
the version-PR step rewrites that file in the working tree. So the delivery steps
could build, publish and tag a `.deb` for a version that existed only on the
unmerged changeset-release branch — which shipped an artifact whose postinst
could not resolve, while the run reported success. The delivery version is now
pinned once, before any mutation.

Also: `scripts/*.test.ts` never ran in CI — `--filter '@celilo/*'` cannot reach a
directory that is not a workspace package. The root test scripts now run them,
and the coverage gate covers non-package directories.
