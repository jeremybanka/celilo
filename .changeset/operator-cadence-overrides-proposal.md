---
---

OpenSpec change proposal `operator-cadence-overrides`: make every per-module cadence
(backup schedule, backup retention, health-check interval) an operator override stored in
`module_configs` and resolved at read time, with the manifest as suggestion only. Planning
artifacts only — no package release.
