---
'@celilo/event-bus': minor
'@celilo/cli': patch
---

Only one event-bus dispatcher may run per bus, and a duplicate is now visible.

celilo-mgr ran two `celilo events run` processes against one bus for 40 days without
anything preventing, detecting, or reporting it. Four changes:

- A dispatcher refuses to start while another dispatcher's process is alive. Exclusion
  lives in the dispatcher rather than the systemd unit because the orphan was outside
  the unit's cgroup entirely — no `KillMode`/`Restart` setting could have reached it.
- The heartbeat row is keyed per process (`host:pid`), not per host. Two dispatchers
  used to overwrite one row, so pid/started_at/version reported whichever wrote last
  and the doctor's code-currency check (ISS-0121) read a coin flip.
- `health()` (`celilo events status`, `celilo system doctor`) reports live dispatchers
  and their pids, with a `duplicate_dispatcher` status.
- Timer ticks are claimed with a conditional upsert before emission. The previous
  read-then-emit-then-write let two dispatchers emit the same tick as two distinct
  events, which per-delivery claiming cannot deduplicate.

Also fixes the claim transaction, which was DEFERRED despite a comment claiming
IMMEDIATE: it took a read lock and upgraded to a write lock, the one path
`busy_timeout` does not retry, so every overlapping claim threw SQLITE_BUSY.
