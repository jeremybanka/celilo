---
"@celilo/cli": patch
---

fix(release): derive the @celilo/* package graph instead of hand-listing it

Replaces the hand-maintained package lists (which drifted apart and turned
npm-consumer-smoke red for days when @celilo/core was forgotten) with a single
derived source of truth, scripts/workspace-graph.ts. See
apps/celilo/designs/WORKSPACE_PACKAGE_GRAPH.md.

- @celilo/e2e: the e2e packer and build.ts now derive the install closure from
  the live workspace, so a new @celilo/* package or dep edge can't be silently
  omitted from the npm simulator (@celilo/core is now staged for consumers). The
  pin-rewriter throws on an unknown workspace: dep instead of skipping it.
- @celilo/cli: the publish driver derives its publishable set (all non-private
  @celilo/* packages) rather than a 5-entry hardcoded list, so @celilo/core,
  @celilo/mcp, and @celilo/visualizer are no longer invisible to it.

Also: a ci.yml sync gate that fails the instant the closure literal drifts from
the derivation, a workflow-trigger-path staleness lint, and changeset-named-package
validation. `@celilo/e2e` stays ignore-listed in `.changeset/config.json`
(released manually via the `chore(e2e): release 0.9.x` flow — too large for npm,
ISS-0047), so its packer changes above ship with the next manual e2e release, not
a changeset version bump.
