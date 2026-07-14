---
---

fix(forgejo-runner,forgejo-builder): recover a STALE runner registration from on_install (ce-f84)

No npm package release (empty changeset) — this only touches the module hook
scripts under `modules/forgejo-runner/scripts` and `modules/forgejo-builder/scripts`,
which ship via the celilo module registry, not the npm workspace.

Previously `on_install` skipped registration whenever `.runner` was present, so a
runner whose registration went stale (forge redeploy / registration lapse) could
only be recovered by SSHing into the VM to delete `.runner` and re-run the hook.
Now the hook verifies the registration is actually online (against the daemon's
own log, since systemd stays `active` while act_runner retries a rejected
registration forever) and re-registers when stale — or immediately when the
operator passes `force=true` (e.g. `celilo hook run forgejo-builder on_install
force=true`), so celilo self-heals with no manual VM access.
