---
'@celilo/capabilities': minor
---

source_forge: support all four Forgejo runner registration scopes

`SourceForgeScope` widens from `'org' | 'repo'` to
`'instance' | 'org' | 'user' | 'repo'`, matching what Forgejo actually offers.
These four form a tree, not a ladder: `org` and `user` are **siblings**, so an
org-scoped runner is invisible to a repo in a user namespace and vice versa.
Only `instance` spans both.

That sibling relationship is celilo#627 — a runner scoped to the `celilo` org
could never claim jobs in `forgejo-admin/*`, and the run sat in `waiting`
forever with no error anywhere. Nothing in the type system could express the
fix, because the scopes that span owners were not in the union.

Adds `buildRunnerTokenRequest()` and `describeRunnerScope()`, which validate a
runner module's scope configuration at the boundary and render what a request
actually covers. The rules they enforce are relational — `instance` takes no
owner, `repo` requires one, a stray `repo` on `org` scope is an error rather
than something to ignore — so a manifest `pattern` cannot express them. They
live here rather than in either runner module because `forgejo-runner` and
`forgejo-builder` configure registration identically and have drifted before;
a rule enforced in one and not the other produces a runner registered at the
wrong level, which fails silently rather than loudly.

Backward compatible: `scope` still defaults to `org`, and `owner` becoming
optional only admits `instance`, which rejects an owner outright.
