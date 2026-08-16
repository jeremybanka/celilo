---
'@celilo/cli': patch
---

Give the `stdout-is-undecorated` setup hook a budget as large as the work inside it.

The hook spawns `module import`, budgeted 60s, but bun's DEFAULT hook timeout is
5s — so the hook killed the import at 5001ms. The failure surfaced as
`status: null` with an empty stderr, which reads as "module import is broken"
rather than "this hook is not allowed to take as long as the work inside it".

`module import` runs ansible-galaxy, measured at ~7s locally. CI is under 5s, so
the suite was green there and red on any slower machine.
