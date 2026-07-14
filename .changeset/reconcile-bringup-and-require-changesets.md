---
---

chore(release): adopt changeset-per-PR discipline; record the manual bring-up releases

No package release (empty changeset) — this PR only adds CI tooling. It also
records the reconciliation for ISS-0146 / #215: the `@celilo/mcp` v1 work
(node-native `@celilo/mcp` + the `@celilo/core` lift, PRs #312/#313) and the
`0.11.0-alpha.0` cli line were published MANUALLY, bypassing changesets. As of
now every workspace package's `package.json` version matches npm `latest`
(`@celilo/cli` 0.11.0, `@celilo/core`/`@celilo/mcp` 0.1.0, `@celilo/capabilities`
0.6.0, `@celilo/cli-display` 0.1.9, `@celilo/event-bus` 0.1.8) and `.changeset/`
holds no phantom pending bumps — so no re-bump is required to reconcile.

Going forward: every PR carries a changeset (`bunx changeset`, or
`bunx changeset --empty` for no-release changes like this one), enforced by the
new `changeset-check` workflow. Once one dispatch run of `release.yml` is
verified green on the builder, re-enable its `push: [main]` trigger. See
apps/celilo/designs/FORGEJO_CI_PUBLISH.md.
