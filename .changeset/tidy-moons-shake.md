---
'@celilo/cli': patch
---

Fix: an escalation policy assigned to a monitor now applies to alerts that are
already firing.

The policy was copied onto each alert when the alert was created, and the sweep
resolved it from that copy — so `celilo escalation-policy assign` reported
success but changed nothing for any alert already live, which is the only
situation in which anyone runs it. A real check went 20 hours without paging
anyone while the sweep kept reporting it unrouted. The policy is now read from
the monitor on every sweep; `alerts.escalation_policy_id` is dropped.

Alongside it, the state is now inspectable: the sweep names each unrouted alert
and the monitor to assign to, `celilo monitor list` has a POLICY column, and
`celilo alerts list --json` reports each alert's `monitor`, `escalationPolicy`,
`escalationStep`, and `nextEscalationAt`.
