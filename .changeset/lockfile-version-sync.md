---
---

CI only — no package release.

`changeset version` rewrote package.json versions and never regenerated
bun.lock, so every release left main's lockfile recording the PREVIOUS
versions. `--frozen-lockfile` did not catch it: frozen mode validates dependency
RESOLUTION, and a workspace package's own version field is not a resolution
input. The version step now runs `bun install --lockfile-only`, and a gate
asserts the lockfile matches the workspace.
