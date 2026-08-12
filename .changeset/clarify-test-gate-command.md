---
'@celilo/cli': patch
---

Clarify in CLAUDE.md that the repo-root test gate is `bun run test`, not a bare `bun test`.

The two are different commands and only the first is the gate. `bun run test` runs each workspace package's suite with that package's cwd (`bun run --filter '@celilo/*' test`). A bare `bun test` at the repo root does unscoped discovery with the wrong cwd, which fails 668 tests that are entirely artifacts of the invocation, and additionally runs the Docker e2e suites without taking the cele2e run-lock.
