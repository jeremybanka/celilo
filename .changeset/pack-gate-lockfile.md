---
---

CI-only: drop `--frozen-lockfile` from ci.yml's install so a `bun.lock` exists,
and give the `cele2e-wait` subprocess tests a timeout larger than the helper's.

`bun.lock` is gitignored, so the flag could never detect drift; its only effect
was suppressing the lockfile write, leaving CI as the one environment without
one. `bun pm pack` resolves `workspace:` specs out of the lockfile and hard-errors
without it, which is why the `no-workspace-specs-in-pack` recurrence gate was red
in CI and green everywhere else. No package changes.
