---
'@celilo/cli': patch
---

test: pin the subscriber-naming invariant `checkSubscribers` classifies by (#624)

The stale-subscriber check tells core-owned rows from module-owned ones by a
naming convention — module rows are scoped `<registered_by>.<sub>`, core rows
are not scoped under their registrar id — that #646 documented but nothing
enforced. Two guards now assert it at the sites that establish it: no core
registrar produces a module-shaped row, and `resolveSubscription` always scopes
the name under the id it stamps in `registeredBy`.
