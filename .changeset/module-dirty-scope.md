---
'@celilo/cli': patch
---

Scope a module's dirty-tree check to that module (#544).

`collectGitInfo` ran `git status --porcelain` with the module directory as cwd
and no pathspec. `git status` reports the whole repository regardless of cwd, so
the scoping never happened: every module was judged against every other module's
changes plus the repo root's.

This aborted the module-registry half of a release. The pipeline runs
`bun install` between module publishes, which rewrites the tracked root
`bun.lock` (tracked as of #534), so the first several modules published and the
next one failed with `Working tree at modules/<module> has uncommitted changes`
— naming a module that was clean, and sending the operator to inspect it. It
presented as a random module failing, because which one it named depended only
on publish order.

The fix is the `-- .` pathspec. Both callers (`module publish` and the
`git-hygiene` validator) already passed a module path and always meant
per-module scoping — the function's own docstring said so.

The existing tests asserted the argv `collectGitInfo` constructs rather than
what it concluded, which is why they stayed green throughout. Replaced with a
gate that drives the real git runner against a real checkout, mutation-checked:
removing the pathspec turns it red.
