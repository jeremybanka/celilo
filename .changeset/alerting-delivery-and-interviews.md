---
'@celilo/cli': minor
---

feat(alerting): monitors, escalation, delivery, and interviews over a transport

Completes the alerting system (openspec/changes/add-alerting), groups 4–14.

**Monitoring** — `celilo monitor add|list|run|enable|disable` watches a module's
`health_check` hook or a built-in audit category. `celilo alerts sweep` runs on
`timer.tick.5m` and is what makes alerting run by itself: run due monitors →
promote past-grace alerts → re-evaluate suppression → flush quiet-hours
deferrals → notify.

**Alerts** — `celilo alerts list|ack|silence|resolve`, plus an observed-health
column on `celilo module list` (healthy / failing(n) / suppressed / not
observed). Resolution is by set difference against a SUCCESSFUL run; a run that
could not *execute* resolves nothing and raises a module-level alert instead.

**People and escalation** — `celilo person`, `celilo route`,
`celilo escalation-policy`. Quiet hours defer the message while the escalation
clock keeps running, so a deferred page arrives when someone is reachable
rather than being skipped. Suppression is derived from deployment topology and
never configured.

**Delivery** — `celilo alerts poll` reads replies off every bidirectional
transport. celilo-mgr polls; nothing calls in, so the ack path never depends on
the public HTTPS it may be paging about. An ack is broadcast to every other
paged route, naming who took it.

**Interviews over a transport** — the same send path, token table and inbound
path carry deploy questions; only what `targetId` points at differs. A terminal
responder wins when stdin is a TTY, and `secret.*` questions are refused
outright rather than typed into a chat.

Also registers the `notification` capability in the capability loader — without
it, a deployed transport module reported "does not provide the notification
capability" despite plainly providing it.

Additive: with no monitors and no routes configured, nothing changes.
