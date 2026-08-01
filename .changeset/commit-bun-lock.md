---
---

Tooling only — no package release. `bun.lock` is now committed, and CI installs
with `--frozen-lockfile` again so a lockfile that disagrees with `package.json`
fails instead of being silently re-resolved.
