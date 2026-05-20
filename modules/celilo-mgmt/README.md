# celilo-mgmt

The celilo management server itself, deployed as a celilo module.

This is the Phase 1 skeleton from
[`v2/MANAGEMENT_AS_NETAPP.md`](../../v2/MANAGEMENT_AS_NETAPP.md) — it
replaces (eventually) `install.sh` and the hand-rolled
`celilo system init` interview with the same module pipeline every
other celilo module uses. Subsequent phases add backup/restore hooks,
build-bus self-update, and full deprecation of the legacy paths.

## What it does today (Phase 1)

When deployed, the Ansible role:

1. Installs base packages (`curl`, `git`, `ansible`) via apt or brew.
2. Installs **bun** via the official `curl | bash` installer (idempotent).
3. Installs **Docker** (Debian apt repo, macOS brew cask) — optional via
   `install_docker=false`.
4. Installs **Terraform** (HashiCorp apt repo, brew on macOS) — optional
   via `install_terraform=false`.
5. Installs the celilo CLI globally: `bun add -g @celilo/cli`.
6. Authorizes the operator's SSH public key for root.
7. Configures `/etc/resolv.conf` with the chosen primary + fallback DNS
   servers (Debian/Ubuntu only — macOS uses scutil and is left alone).

Then the `on_install` hook:

1. Runs `celilo system init --accept-defaults <network/dns/ssh overrides>`
   to create the celilo DB at the configured `db_path` and apply the
   chosen system configuration.
2. Runs `celilo machine add ...` so the management host appears in its
   own machine pool from the get-go.

(`celilo system init` is the legacy bootstrap path. Phase 2 of
the spec replaces this shellout with a typed API call once the
remaining prompt logic is ported to manifest variables.)

## Install flow

### Fresh box (no celilo yet)

```bash
curl -fsSL https://celilo.computer/bootstrap.sh | bash
```

The bootstrap script installs `bun` + `@celilo/cli`, initializes the
celilo DB with defaults, and imports the celilo-mgmt module from the
celilo.computer registry. It prints the remaining (operator-driven)
commands to finish standing up the management server. Non-interactive
— safe to run from CI / cloud-init.

### Existing celilo install

```bash
# 1. Add this host to the machine pool (only needed if it's not already there).
celilo machine add --hostname <name> --ip <ip> --ssh-user <user> --ssh-key-file <path>

# 2. Earmark the machine for the celilo-mgmt module.
celilo machine earmark <hostname> celilo-mgmt

# 3. Configure module variables (or pass via 'celilo module config set
#    celilo-mgmt <key> <value>' / non-interactively).
celilo module config celilo-mgmt

# 4. Deploy.
celilo module deploy celilo-mgmt
```

## OS support

| OS family       | Status   |
|-----------------|----------|
| Ubuntu / Debian | Tested   |
| macOS (brew)    | Tested   |
| Arch, RHEL, etc | Add tasks under `ansible/roles/celilo-mgmt/tasks/`. |

## Files

```
manifest.yml                              # variable + capability declarations
celilo/types.d.ts                         # generated config type
ansible/playbook.yml.tpl                  # top-level playbook (one role)
ansible/roles/celilo-mgmt/tasks/main.yml  # OS dispatch + common bits
ansible/roles/celilo-mgmt/tasks/debian.yml
ansible/roles/celilo-mgmt/tasks/darwin.yml
ansible/roles/celilo-mgmt/tasks/install-bun.yml
scripts/on_install.ts                     # DB init + self-registration
scripts/health-check.ts                   # DB + machine-list liveness
scripts/package.json                      # workspace dep on @celilo/capabilities
```

## Related

- [`v2/MANAGEMENT_AS_NETAPP.md`](../../v2/MANAGEMENT_AS_NETAPP.md) — spec
  this module implements.
- [`v2/BUILD_BUS.md`](../../v2/BUILD_BUS.md) — celilo-mgmt's
  `on_upstream_publish` hook (Phase 6 of the spec, not yet shipped)
  closes the self-update loop.
- [`v2/CI_PIPELINE.md`](../../v2/CI_PIPELINE.md) — celilo-mgmt is the
  obvious host for the forgejo instance once that lands.
