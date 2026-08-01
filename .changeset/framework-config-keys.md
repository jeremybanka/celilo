---
'@celilo/cli': patch
---

Make `auto_upgrade` and `upgrade_policy` settable on every module (#515).

`module config set` validated keys against the module manifest's
`variables.owns`, so a key no module declared could never be set. Nothing
declares `upgrade_policy`, which made `always-safe` — the only control over
unattended-upgrade risk — permanently unreachable: `pickUpgradePolicy()` could
only ever read `undefined` and fall back to `by-semver`. `auto_upgrade` worked
only because one module happened to declare it.

These describe how celilo treats a module, not how the module configures
itself, so they are now accepted on any module. Values are validated at set
time rather than coerced at read time: both readers fail OPEN on an
unrecognized value (`upgrade_policy` → `by-semver` → fast posture → no backup),
so a typo would look like it took effect.
