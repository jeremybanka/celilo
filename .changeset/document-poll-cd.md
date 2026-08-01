---
'@celilo/cli': patch
---

Document module auto-upgrade (registry-poll CD) as a shipped capability.

CD's pull half — the timer-driven registry poll that upgrades opted-in modules
unattended — has been working on the production fleet since 2026-08-01 but was
documented only inside `openspec/changes/build-bus-poll-cd`, i.e. as proposed
future work. Nothing in `openspec/specs/` covered it, and
`CELILO_SUBSYSTEMS.md` described `celilo apt-upgrade` (celilo upgrading itself)
with no entry for the loop that upgrades the modules celilo manages — two
different subsystems that are routinely confused.

Adds `openspec/specs/module-auto-upgrade/spec.md` and the corresponding
`CELILO_SUBSYSTEMS.md` entry. Patch rather than an empty changeset because
`CELILO_SUBSYSTEMS.md` is in `apps/celilo/package.json#files`, so the stale copy
ships to consumers of `@celilo/cli`.

The spec records two things that are easy to get wrong and cost real time:

- The subscription handler must pass `--poll` explicitly. The dispatcher appends
  the event id positionally, and `module upgrade`'s module-name argument is
  optional, so a bare handler consumed the id as a module name and failed every
  tick — 3108 abandoned deliveries with nothing reporting it.
- `upgrade_policy=always-safe` guarantees safe *posture*, NOT a backup. The
  backup additionally requires the target manifest to declare an `on_backup`
  hook; without one the upgrade warns and proceeds. Harmless for a static site,
  not harmless for a data-bearing module whose config reads `always-safe` and
  looks protective.
