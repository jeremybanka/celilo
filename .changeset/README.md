# Changesets — celilo's release flow

celilo publishes on **merge to `main`**, driven by Changesets. The full design is
in `apps/celilo/designs/FORGEJO_CI_PUBLISH.md` (Phase 2, decision D-A).

## Adding a changeset to your PR

Run `bunx changeset`, pick the bump for each changed `@celilo/*` package, and
commit the generated `.changeset/*.md` with your PR. A PR with **no** changeset
ships nothing — docs / infra-only changes are fine without one.

## What Changesets governs — and what it doesn't

- **Governs:** the published npm workspace packages — `@celilo/cli`,
  `@celilo/capabilities`, `@celilo/cli-display`, `@celilo/event-bus`. On merge it
  bumps versions, writes changelogs, and publishes them to npm.
- **Ignored:** `@celilo/e2e` (too large for npm — keep artifacts out of the e2e npm tarball, celilo#116) and the private
  `@celilo/registry-server`.
- **NOT its job:** celilo **modules** (caddy, forgejo, …) publish to the celilo
  registry, not npm — a separate step in the release workflow.

## Alpha vs release

The operator chooses at release time via Changesets pre-release mode (design doc
D-B): alpha during iteration, promote after consumer e2e is green.
