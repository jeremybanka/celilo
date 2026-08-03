---
---

Stop `icon-board.test.ts` racing its own timeout on CI.

`generateIconBoard` is expensive by nature — rejection-sampling placement (up to
`count * 80` tries), two W*H obstacle grids, then trace routing. It costs ~540ms
on a dev Mac and ~4000ms on the CI runner, against Bun's default 5000ms per-test
budget. Three of the four tests each recomputed the same deterministic board, so
every one sat at ~80% of its timeout and flaked whenever the runner was loaded —
reddening PRs that touch nothing in this package (#569).

The fixtures are now computed once at module scope, so no test races the budget.
Test-only: `@celilo/visualizer` publishes `src/` and `README.md`, so the shipped
package is byte-identical and there is nothing to release.
