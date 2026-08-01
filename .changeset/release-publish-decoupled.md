---
---

CI only — no package release.

`release.yml` decided publish-vs-version-PR from "are there pending
changesets?", a proxy for the real contract ("does npm match main?"), and
treated the two modes as mutually exclusive. Any newly-merged changeset
therefore made a dispatch skip the publish and report success having shipped
nothing — five packages sat merged-but-unpublished with nothing red anywhere.

The two conditions are now independent, so a run can publish what main already
carries AND open the version PR for what is still pending. The decision moved
into `scripts/release-state.ts` so it is unit-testable; inline YAML nobody can
run is why the old behaviour was never watched to fail.
