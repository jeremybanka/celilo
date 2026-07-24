## Status

**~54% done (6.5/12 implementation tasks) — heavily SUPERSEDED.** Archive candidate: **NO**.
The GOAL (a repeatable path from nothing to a running management server) is
achieved, but via a **.deb + `bootstrap.sh` + celilo-mgmt module** mechanism, NOT
the proposed operator-run Ansible playbook. The remaining unchecked tasks all
target a **web UI over HTTP** (secret key, admin user/password, management URL)
that does not exist — the mgmt server is CLI + SSH-API only (per CLAUDE.md "there
is NO web frontend yet"). Those tasks are effectively **obsolete**, not pending.
Evidence:
- provisioning path = `.deb` postinst, not Ansible: `packaging/celilo/scripts/postinst`, `packaging/celilo-bootstrap/scripts/deploy-once.sh`.
- operator entrypoint = `bootstrap.sh` (curl | bash), not a playbook: `modules/celilo-website/site/public/bootstrap.sh`, `.../install.sh:8-16`.
- no `CELILO_SECRET_KEY` / admin user / HTTP-UI systemd unit anywhere (grep clean; `packaging/celilo/nfpm.yaml` ships no `.service`).

## 1. Playbook scaffold

- [x] 1.1 Create `bootstrap/` Ansible playbook + inventory — DONE (superseded): repeatable provisioning path exists as `modules/celilo-website/site/public/bootstrap.sh` + the `.deb` postinst (`packaging/celilo/scripts/postinst`), not an Ansible playbook run from the operator's machine.
- [x] 1.2 Proxmox connection as API key; no network/VLAN/LXC tasks — DONE (superseded): honored — Proxmox is a service configured with an API key; the bootstrap path does no network/VLAN/LXC provisioning (deploys `celilo-mgmt` via `celilo module deploy`).

## 2. Provision the management server

- [x] 2.1 Install runtime dependencies — DONE (superseded): postinst runs `mise install` (pinned bun), `packaging/celilo/scripts/postinst:40-48`; full platform contract in `apps/celilo/src/system/prereqs.ts`.
- [x] 2.2 Install the Celilo application — DONE (superseded): postinst `bun add @celilo/cli@<pinned>`, `packaging/celilo/scripts/postinst:50-54`.
- [x] 2.3 Initialize the SQLite database (run migrations) — DONE (superseded): postinst `celilo system init --accept-defaults` (fresh) / `system migrate` (existing), `packaging/celilo/scripts/postinst:65-69`.
- [ ] 2.4 Generate `CELILO_SECRET_KEY` + admin password; write env file — NOT DONE (likely obsolete). No `CELILO_SECRET_KEY` anywhere; `packaging/celilo/conffiles/env.example` has AWS/override vars only, no server secret or admin password. The runtime master key is auto-generated on demand (`secrets/master-key.ts`); there is no admin-password concept.
- [ ] 2.5 Create the initial admin user — NOT DONE (likely obsolete). No admin-user concept in the codebase; the mgmt server has no login/UI. Remote access is per-key SSH-API authz (`celilo api grant`), not an admin user.
- [ ] 2.6 systemd service running the server + serving the UI over HTTP — NOT DONE (partial + obsolete). A systemd unit exists but it is a one-shot deploy (`packaging/celilo-bootstrap/systemd/celilo-bootstrap-deploy.service` → `deploy-once.sh` → `celilo module deploy celilo-mgmt`), not a long-running HTTP UI server. No HTTP UI exists to serve.

## 3. Completion output

- [ ] 3.1 Print management URL, one-time admin credentials, next steps — NOT DONE (obsolete). No UI/URL/admin credentials; `bootstrap.sh`/`install.sh` print CLI next steps (PATH, `celilo system init`) instead.
- [ ] 3.2 Ensure credentials written once, not re-displayed on re-run — NOT DONE / N/A (no credentials generated).

## 4. Idempotency & verification

- [x] 4.1 Make each task idempotent — DONE (superseded): postinst is idempotent — `getent` guards for user/group, conffile-seed `[ ! -f ]` guard, `system init` vs `system migrate` split, `mise install` re-download-only, `packaging/celilo/scripts/postinst:27-69`.
- [ ] 4.2 Run against a clean host; server starts; UI answers over HTTP — VERIFY-ONLY + no UI. The cele2e install path exercises `bootstrap.sh`/`.deb` provisioning, but there is no HTTP UI to answer. (manual/runtime — not verified here)
- [x] 4.3a Re-run makes no destructive changes — DONE (superseded): idempotent postinst (see 4.1).
- [ ] 4.3b No duplicate admin on re-run — N/A (no admin user is created; obsolete with 2.5).
