---
'@celilo/cli': minor
---

A module's health-check cadence is now operator-settable and resolved at read time:
`celilo module config set <module> health_check_interval <cadence>`, `manual` to stop
watching it, `module config unset` to follow the manifest again. `celilo module status`
shows the effective cadence and its source.

This closes a failure that was silent in both directions. The cadence used to be seeded
onto the `monitors` row at first deploy and never reconsulted, so an author who corrected
a bad interval never reached an existing install — and since nothing ever wrote
`monitors.intervalMinutes` after that insert, an operator's only way to re-cadence a
module was raw SQL against `celilo.db`.

`monitors.intervalMinutes` and `monitors.enabled` are now meaningful for `builtin_check`
rows only. New `celilo monitor set-interval <check> <cadence>` re-cadences a built-in
check in place, keeping its alert history. `monitor set-interval`, `monitor enable` and
`monitor disable` refuse a module target and name the per-module command instead.

**A module whose effective cadence is `manual` raises no health-coverage finding.** The
check exists to catch blindness nobody chose; an opt-out is a recorded decision, and a
finding asking for the action the operator just declined can never be cleared.

`celilo system migrate` — which the `.deb` postinst runs on every apt upgrade — carries
existing monitor rows into `module_configs`: a cadence that diverges from its manifest is
written as an override, and a disabled monitor becomes `manual`. Without that step this
upgrade would silently revert every operator's cadence and resume watching modules they
had stopped watching. It is idempotent and writes only where no override exists.
