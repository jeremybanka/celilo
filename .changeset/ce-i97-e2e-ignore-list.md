---
---

fix(release): ignore-list @celilo/e2e in changesets so the first release run can't mis-publish it (ce-i97)

Empty changeset — no npm release. `.changeset/config.json` had `ignore: []`
while the README and multiple changeset descriptions treat `@celilo/e2e` as
ignore-listed (released manually via the `chore(e2e): release 0.9.x` flow — too
large for npm, ISS-0047). The first `changeset version`/`publish` run would have
versioned+published e2e contrary to intent, reintroducing the main-vs-npm drift
ISS-0146/#215 reconciled.

- `.changeset/config.json`: add `@celilo/e2e` to `ignore`.
- `.changeset/derive-workspace-package-graph.md`: drop its stale `@celilo/e2e: patch`
  bump and the text that claimed the ignore was removed.
- `scripts/validate-changesets.ts`: recurrence gate — the CI changeset check now
  fails if `@celilo/e2e` is ever dropped from the ignore list.
