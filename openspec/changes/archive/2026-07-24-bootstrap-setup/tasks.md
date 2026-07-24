## Status

**SUPERSEDED — goal achieved via a different mechanism; obsolete tasks trimmed.**
Archive: **YES (with `--skip-specs`)** — the proposed design was not the one that shipped, so
its delta spec must NOT be synced into the specs.

The GOAL (a repeatable path from nothing to a running management server) is met via the
**`.deb` postinst + `bootstrap.sh` + celilo-mgmt module** path — already speced by
`apt-package-install`, `bootstrap-meta-package`, and `management-as-module`. The proposed
**operator-run Ansible playbook + web UI + admin user** was never built, and the mgmt server is
CLI + SSH-API only (no web frontend). The six web-UI/admin/credential tasks (old 2.4–2.6, 3.1,
3.2, 4.3b) were **obsolete, not pending**, and have been dropped. Every remaining task is
DONE-by-supersession.
Evidence:
- provisioning path = `.deb` postinst, not Ansible: `packaging/celilo/scripts/postinst`, `packaging/celilo-bootstrap/scripts/deploy-once.sh`.
- operator entrypoint = `bootstrap.sh` (curl | bash), not a playbook: `modules/celilo-website/site/public/bootstrap.sh`, `.../install.sh:8-16`.
- no `CELILO_SECRET_KEY` / admin user / HTTP-UI systemd unit anywhere (grep clean).

**Capabilities touched:** `bootstrap-provisioning`

## 1. Playbook scaffold

- [x] 1.1 Create `bootstrap/` Ansible playbook + inventory — DONE (superseded): repeatable provisioning path exists as `modules/celilo-website/site/public/bootstrap.sh` + the `.deb` postinst (`packaging/celilo/scripts/postinst`), not an Ansible playbook run from the operator's machine.
- [x] 1.2 Proxmox connection as API key; no network/VLAN/LXC tasks — DONE (superseded): honored — Proxmox is a service configured with an API key; the bootstrap path does no network/VLAN/LXC provisioning (deploys `celilo-mgmt` via `celilo module deploy`).

## 2. Provision the management server

- [x] 2.1 Install runtime dependencies — DONE (superseded): postinst runs `mise install` (pinned bun), `packaging/celilo/scripts/postinst:40-48`; full platform contract in `apps/celilo/src/system/prereqs.ts`.
- [x] 2.2 Install the Celilo application — DONE (superseded): postinst `bun add @celilo/cli@<pinned>`, `packaging/celilo/scripts/postinst:50-54`.
- [x] 2.3 Initialize the SQLite database (run migrations) — DONE (superseded): postinst `celilo system init --accept-defaults` (fresh) / `system migrate` (existing), `packaging/celilo/scripts/postinst:65-69`.

## 3. Idempotency & verification

- [x] 3.1 Make each task idempotent — DONE (superseded): postinst is idempotent — `getent` guards for user/group, conffile-seed `[ ! -f ]` guard, `system init` vs `system migrate` split, `mise install` re-download-only, `packaging/celilo/scripts/postinst:27-69`.
- [x] 3.2 Re-run makes no destructive changes — DONE (superseded): idempotent postinst (see 3.1).

<!-- Dropped as obsolete (targeted a web UI / admin-user / one-time credentials that the
     CLI + SSH-API mgmt server does not have): generate CELILO_SECRET_KEY + admin password;
     create initial admin user; systemd service serving a UI over HTTP; print management URL +
     admin credentials; one-time credential display; no-duplicate-admin-on-re-run. -->
