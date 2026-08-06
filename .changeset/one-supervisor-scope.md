---
'@celilo/cli': patch
---

Refuse to install a second same-named dispatcher unit, and make the doctor check supervision rather than a file's existence.

`celilo-events.service` is the unit name in BOTH the user and the system scope, so the
two are different services that look identical in every operator-facing string. On
celilo-mgr that produced a dead system unit alongside a live user-scope one: `systemctl
status celilo-events.service` reported `inactive (dead)` while the dispatcher ran fine —
and it is how the box came to run two dispatchers for 40 days (#580).

- `celilo events install-daemon` — which defaults to **user** scope — now refuses when
  the other scope already has a unit, naming it and how to remove it. `--print` still
  renders (it creates nothing, and the celilo-mgmt Ansible role captures it), reporting
  the conflict as `conflict` on the plan.
- `checkDispatcher` compares the running dispatcher's pid against each installed unit's
  `MainPID` instead of testing that a unit file exists, and fails when they disagree or
  when both scopes are installed. A probe that cannot reach systemd returns null and the
  check makes no supervision claim — ignorance is not evidence of an orphan.
