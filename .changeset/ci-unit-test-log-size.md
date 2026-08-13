---
---

ci: stop `bun run --filter` redrawing its live progress tree into the CI log

The Unit tests step ran under a pty, so bun drew its animated multi-package
tree; with no cursor movement in the log capture every frame was appended.
That was 286,566 of run 2476's 288,033 lines (22MB), enough to stall the
Forgejo web UI. Piping the step denies bun a terminal and selects its plain
renderer, which prints each line once and elides nothing; `set -o pipefail`
keeps a failing test failing the job.
