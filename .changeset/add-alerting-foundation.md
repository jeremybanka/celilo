---
'@celilo/capabilities': minor
'@celilo/cli': minor
---

feat(alerting): schema, notification capability, and health_check interval

Foundation for the alerting system (openspec/changes/add-alerting), groups 1–3.

`@celilo/capabilities` — new `notification` capability contract
(`send` required, `receive` optional; the absence of `receive` is the
unidirectional flag). Registered in `CapabilityRegistry` /
`KNOWN_CAPABILITY_NAMES` and `CAPABILITY_CONTRACT_VERSIONS` at `1.0.0`.
Purely additive: no existing capability interface changed.

`@celilo/cli` — nine new tables (`people`, `routes`, `escalation_policies`,
`escalation_steps`, `monitors`, `monitor_runs`, `suppression_windows`,
`alerts`, `notification_deliveries`) plus migration `0017_alerting.sql`, and
an optional `hooks.health_check.interval` in the module manifest (the
module's suggested monitoring cadence; the operator's monitor row wins).

Additive and inert — with no monitors configured, nothing changes.
