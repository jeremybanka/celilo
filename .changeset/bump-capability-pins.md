---
---

chore: pin modules to @celilo/capabilities ^0.7.0

Records in the repo what the release pipeline was computing at publish time.
Modules bundle their own copy of @celilo/capabilities (ISS-0104) — a module runs
the capability code it bundles, not the one the main install carries — so the
pin decides which capability code actually reaches the fleet.

Empty changeset: no package release, only dependency pins.
