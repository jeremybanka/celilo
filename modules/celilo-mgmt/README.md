# celilo-mgmt

The celilo management server itself, deployed as a celilo module.

This is the Phase 1 skeleton from
[`openspec/specs/management-as-module/spec.md`](../../openspec/specs/management-as-module/spec.md) — it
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

The role no longer rewrites `/etc/resolv.conf` or authorizes an SSH key —
DNS is discovered (read, not overwritten) and the fleet key is celilo's
own client key. See below.

Then the `on_install` hook (per
[`openspec/specs/progressive-zone-disclosure/spec.md`](../../openspec/specs/progressive-zone-disclosure/spec.md)):

1. **Discovers** the host's DNS resolvers and writes them to system config.
2. **Generates** celilo's fleet SSH keypair (if absent) under the celilo
   state dir and records the public half as `ssh.public_key`. celilo uses
   this key to reach managed machines; add the printed public key to the
   machines celilo will manage.
3. Applies that config (`celilo system apply-config`), which also writes
   the init sentinel, then runs `celilo machine add` so the management
   host appears in its own machine pool from the get-go.
4. Asks celilo to record the network this box sits on
   (`celilo system discover-network`). The module does NOT discover it and
   does NOT write it: networks are celilo's to define
   ([`network-declaration`](../../openspec/changes/networks-are-declared-not-written/specs/network-declaration/spec.md)),
   and `system apply-config` refuses `network.*` keys outright, so this is
   the only path open to it rather than a convention it is asked to honour.
   `dmz`/`app`/`secure` are still not set here — a network comes into
   existence when a module first requires it.

Because network/DNS/ssh are no longer module variables (and network
addressing is no longer defaulted), celilo-mgmt's deploy interview is
empty — the deploy runs non-interactively.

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

- [`openspec/specs/management-as-module/spec.md`](../../openspec/specs/management-as-module/spec.md) — spec
  this module implements.
- [`openspec/changes/build-bus-poll-cd/proposal.md`](../../openspec/changes/build-bus-poll-cd/proposal.md) — celilo-mgmt's
  `on_upstream_publish` hook (Phase 6 of the spec, not yet shipped)
  closes the self-update loop.
- [`openspec/specs/forgejo-runner/spec.md`](../../openspec/specs/forgejo-runner/spec.md) — celilo-mgmt is the
  obvious host for the forgejo instance once that lands.
