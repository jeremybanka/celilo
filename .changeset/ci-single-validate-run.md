---
---

ci: run `validate` once per commit. `ci.yml` had an unfiltered `push:` alongside `pull_request:`, so every push to a branch with an open PR ran the same ~7-minute job twice on the one runner, with the PR's own check queued behind the duplicate. `push` is now restricted to `main`, and `packages/e2e/tests/workflow-trigger-paths.test.ts` fails if any workflow reintroduces the pair. No package releases.
