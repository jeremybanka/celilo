---
---

fix(ci): release.yml authenticates with RELEASE_PAT instead of github.token

Actions deliberately suppresses push/pull_request events for writes made with
the automatic CI token, to stop workflows re-triggering themselves. release.yml
used `${{ github.token }}` to push `changeset-release/main` and open the Version
Packages PR, so that PR arrived with ZERO workflow runs — every required status
context was missing, branch protection reported "some required checks are
missing", and the merge API returned 405 with no way to satisfy it.

`npm-consumer-smoke` is the one that can't recover on its own: it triggers only
on `push` with path filters, and a `workflow_dispatch` re-run does not post a
commit status, so the context stays absent no matter what.

Switching all three writes to a real PAT makes those pushes raise normal events.
The version bump touches `apps/*/package.json` and `packages/*/package.json`,
which match npm-consumer-smoke's filter, so the check runs on its own merits and
the PR merges without a manual override.

Empty changeset: CI-only, no package release.
