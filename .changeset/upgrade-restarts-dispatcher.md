---
'@celilo/cli': minor
'@celilo/core': minor
---

An upgrade now restarts the dispatcher, and a migration can be interrogated (celilo#604).

Landing 0.18.0 on celilo-mgr found three gaps that share one shape: the upgrade path could install new code but not make it run, and could not prove it had.

- `celilo events restart-daemon [--system]` — new. Cycles the dispatcher through its supervisor and verifies on the **bus** that a new process is live reporting the installed `@celilo/event-bus` version. It stops any live dispatcher the supervisor does not own first: an orphan (PPID 1) is invisible to `systemctl restart`, and the one-dispatcher-per-bus guard then crash-loops the unit while the old code keeps serving — with `systemctl` returning 0 into exactly that state.
  System scope goes through `sudo`, and `celilo-bootstrap` ships a scoped grant (`/etc/sudoers.d/celilo-events-restart`) for exactly those two `systemctl` invocations — the unit is root-owned and celilo runs unprivileged, so without it every upgrade would take the honest-but-useless "dispatcher still on old code" branch forever.
- `celilo apt-upgrade` now restarts the dispatcher after migrating, so it leaves the fleet running the code it just installed. A failure at that step fails the command and names which steps did complete. Previously celilo-mgr ran event-bus v0.1.8 for nine days after apt installed v0.2.0.
- `celilo system migrate --status` — new. Reports applied count, the latest applied migration **by name**, and pending ones by name. It opens the DB read-only on purpose: `getDb()` auto-migrates on open, so a status routed through it would repair the state it claims to report.
- `celilo system doctor`'s schema check now also fails on an unapplied journal migration, and its summary names tables **and** columns. The check was already column-aware; the summary said "all 35 schema tables present", which reads as though columns went unchecked — and sent a rollout to `sqlite3` over SSH to confirm a column migration the doctor had in fact verified.

Both new surfaces get MCP tools automatically (`celilo_events_restart_daemon`, `celilo_system_migrate` with `status`), so an MCP-driven rollout no longer needs an SSH exception.
