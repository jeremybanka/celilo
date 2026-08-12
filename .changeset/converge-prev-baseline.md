---
'@celilo/capabilities': patch
---

`.celilo-prev` now records the render that was just applied, not the one it replaced.

`applyRenderedConfig` retained the file it REPLACED, so the record a whole-file
converge uses to tell "I am removing a rule I rendered" from "I do not recognise
this, do not touch it" was always one generation stale. A rule authored by render
N was absent from the baseline at render N+1.

The firewall converge attributes removals with `attributable = removals ∩ previous`,
so withdrawing a rule celilo itself had just rendered read as foreign state and the
converge REFUSED. `unexposeService` swallowed the refusal and continued — so
removing any module left its DNAT rules in place, and its firewall hole open.

Verified on a live firewall: with the fix, uninstalling caddy logs
"Removed 6 rule(s) celilo previously rendered and no longer does" and the
PREROUTING chain comes back empty.
