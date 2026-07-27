---
---

fix(ci): detect release state without needing a git branch ref

`changeset status` diffs against the `main` branch, but release.yml's checkout is
`git init` + `git fetch --depth 1 origin <SHA>` + `git checkout <SHA>` — a
detached HEAD with no `main` ref. It died with "Failed to find where HEAD
diverged from main" (release run 950), blocking the publish entirely.

Parse changeset frontmatter instead: a changeset names its packages there, and an
empty one has an empty block. No git ref, no network, no branch history.

Empty changeset: CI-only, no package release.
