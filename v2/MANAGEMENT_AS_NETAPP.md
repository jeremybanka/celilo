# Management Server as a Celilo Module

## Status

**Draft.** 2026-05-12. Eliminates `install.sh` and most of `celilo
system init` as bespoke code paths. Makes the management server itself
just-another-module from celilo's perspective.

## Context

Today, getting a celilo management server running has its own special
path:

```
curl -fsSL https://celilo.computer/install.sh | bash    # install bun + 3 npm pkgs
celilo system init                                       # interactive interview
celilo machine add <my-mgmt-box>                         # register self
celilo module import ...                                 # bootstrap modules
celilo module deploy ...                                 # deploy them
```

The `install.sh` does just enough to get the `celilo` binary on disk
(bun + the three npm packages). `celilo system init` is a hand-rolled
interactive interview — DB path, default DNS, secrets, etc. None of
this uses the rest of the celilo toolchain (Ansible, Terraform,
capability resolution, module hooks).

Meanwhile, the celilo deploy machinery has all of that. It deploys
homebridge through `ansible-playbook`, generates Terraform for new
machines, resolves capabilities, runs `on_install` hooks, handles
backup/restore. The management server has none of those tools applied
to it. If you want to spin up a second management box, or recover a
crashed one from backup, you're back to manual.

User's framing (2026-05-12):

> A management server is really a `.netapp`. We deploy code. That's
> what we do. We do that all day long. Caddy, authentik, whatever.
> How is a management server any different? It's a special thing to
> deploy. But it doesn't need different tools. We have all the tools.
> Why do we have `install.sh`? Okay, that's to get the bun binaries
> installed. Honestly, we need to move to apt or brew or other OS-based
> installation modes because we need all the software to be installed.
> We need bun, we need docker, we need celilo npm modules, we need
> ansible, we need terraform, we need everything. Once we have all
> that, to get the management server installed, what are we doing?
> `celilo system init`? What should that do? That should initialize
> the database and then it should deploy the management module to the
> system. In fact, we can just remove the whole `system init` interview
> because that interview is being handled by the management module.
> Reference SYSTEM_BACKUP_TERRAFORM_STATE.md. The management server
> should have the ability to create a backup file. We should use
> ansible to set up the management server: use our hooks to ensure
> that when we restore backup data that all the terraform data is
> there. I dislike doing all the management server setup without
> ansible. There's no reason why we should go without. No reason to go
> without any of our tooling when setting up a management server.

> Won't it be nice to be able to manage management servers using a
> celilo netapp? How thorough can we make it? Make sure all the
> directories are there. Make sure its database is migrated. Make sure
> the daemon process is running. Check the event bus for problems, etc.

## User's Vision

The management server is a celilo module. Its entire configuration —
DB path, default DNS, secrets, daemon setup, backup schedule — lives in
`modules/celilo-mgmt/manifest.yml` and gets resolved through the same
capability + interview system every other module uses. The bootstrap
problem ("how do you deploy a management server if you don't have one
yet") gets solved by a tiny one-time apt/brew install that gives you
just enough celilo to deploy the rest.

## Design Decisions

1. **`modules/celilo-mgmt/` is a real module.** Same layout as
   homebridge or caddy: `manifest.yml`, `ansible/`, optionally
   `terraform/`. Declares:
   - System packages it needs (bun, docker, ansible, terraform).
     Installed by its Ansible role using `apt` / `brew` / `package`
     module.
   - The celilo daemon (event-bus, registry, deploy worker — whichever
     services run on a mgmt box).
   - Directory layout (`/var/lib/celilo/`, `/etc/celilo/`).
   - Backup hooks (cross-references
     [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] / its eventual landing
     spot).
   - Health-check hooks for the daemon.
   - Migration hooks for the local DB (Drizzle migrations).

2. **Bootstrap shrinks to `celilo bootstrap`.** Replace `install.sh`
   with a single bash one-liner that:
   ```bash
   curl -fsSL https://celilo.computer/bootstrap.sh | bash
   ```
   What `bootstrap.sh` does (~50 lines):
   - Detect OS (Ubuntu, Debian, Arch, macOS).
   - Install **only the deps needed to run celilo at all**: `bun`
     (via the official installer; can't apt that yet — see Open
     Question on that).
   - `bun add -g @celilo/cli` (just the CLI; not e2e or event-bus —
     those come in via the mgmt module's deps).
   - Pull the `celilo-mgmt` module from celilo.computer:
     `celilo module import celilo-mgmt`.
   - Deploy it to localhost: `celilo module deploy celilo-mgmt
     --target localhost`.
   - The module's deploy is what does the rest — installs docker /
     ansible / terraform via Ansible, sets up the daemon, initializes
     the DB, runs the standard module-config interview.

   The bash script is the irreducible minimum because you genuinely
   can't run `celilo` until `bun` is on disk.

3. **`celilo system init` is deprecated.** Its current
   responsibilities migrate:
   - **DB creation + migration** → handled by the celilo-mgmt module's
     `on_install` hook.
   - **Interactive interview** → handled by the same module-config
     interview every other module uses (the user is prompted for
     DB path, default DNS, etc., the same way they'd be prompted for
     homebridge's accessory list).
   - **Self-registration as a machine** → handled by the
     celilo-mgmt module's `on_install` hook (creates the row for
     itself in the machines table).
   - **TLS / secret generation** → handled by the module's secret
     hooks.

   Keep `celilo system init` as a no-op shim that prints "deprecated;
   use `celilo bootstrap` or deploy the celilo-mgmt module" during the
   migration.

4. **Capability declarations make mgmt module reusable.** The
   `celilo-mgmt` module declares the same capabilities other modules
   use:
   - `provides: event-bus` (other modules on this machine can
     subscribe).
   - `provides: module-deploy-worker` (the daemon that consumes
     publish events from [[v2/BUILD_BUS.md]] and deploys updated
     modules).
   - `requires: container-service` (so the operator's Proxmox or
     similar is wired up).
   - `requires: dns-internal` (so the mgmt host has a stable internal
     name).

5. **Backup and restore are first-class.** The mgmt module ships
   `on_backup` and `on_restore` hooks that:
   - Snapshot the celilo DB (`/var/lib/celilo/celilo.db`).
   - Snapshot the Terraform state files (cross-ref
     [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]]).
   - Snapshot the deployed-modules manifest list.
   - On restore: lay it all back down, re-run migrations, re-deploy
     each module to verify state matches.

   This means recovering a crashed mgmt box becomes:
   ```
   curl -fsSL https://celilo.computer/bootstrap.sh | bash
   celilo restore --from <backup-url>
   ```
   No bespoke recovery procedure.

6. **Self-deploying-self handles updates.** Once
   [[v2/BUILD_BUS.md]] is in place, the celilo-mgmt module is itself
   a build-bus subscriber for its own upstream npm deps + module
   updates. New `@celilo/cli` published → mgmt module hook runs
   `bun update -g @celilo/cli` after backing up and verifies the daemon
   restarts cleanly. The "Phase 3 global upgrade" we built in
   `scripts/publish.ts` becomes a special case of this general pattern.

7. **Multiple mgmt boxes become trivial.** Want a hot-standby
   management server? `celilo bootstrap` on the standby, then
   `celilo restore --from <primary-backup>`. Identical config, ready
   to fail over.

## Implementation Plan

**Phase 1 — Skeleton module.**
- Create `modules/celilo-mgmt/` with manifest, ansible role, minimal
  hooks.
- Roles install bun (idempotent if already present), docker, ansible,
  terraform.
- Module's `on_install` creates the celilo DB at the configured path
  and runs migrations.

**Phase 2 — Interview migration.**
- Inventory what `celilo system init` asks today.
- Move each question into a `manifest.yml` variable on the celilo-mgmt
  module so the standard module-config interview covers them.
- Verify that running the celilo-mgmt module's deploy on a fresh box
  produces the same end state as `celilo system init`.

**Phase 3 — bootstrap.sh.**
- Write the minimal bash bootstrap (~50 lines).
- Host at `celilo.computer/bootstrap.sh` (alongside or replacing
  `install.sh`).
- Test against fresh Ubuntu, fresh Debian, fresh macOS.

**Phase 4 — Backup/restore hooks.**
- Implement `on_backup` and `on_restore` for the celilo-mgmt module.
- Add `celilo backup create` and `celilo restore` top-level commands
  (these delegate to module hooks, similar to deploy).
- Snapshot format: tar of DB + terraform state + module manifest list.

**Phase 5 — Deprecation of old paths.**
- `celilo system init` prints deprecation, suggests the new flow.
- `install.sh` redirects to `bootstrap.sh` (or stays as a
  backward-compatibility alias).
- Old `install.sh` removed after a deprecation cycle.

**Phase 6 — Build-bus self-update.**
- Wire celilo-mgmt as a [[v2/BUILD_BUS.md]] subscriber for
  `publish.npm.@celilo/cli@*` and `publish.npm.@celilo/e2e@*`.
- Hook: backup, `bun update -g`, restart daemon, verify health.
- If health-check fails post-update, auto-rollback via restore.

## Migration Notes

Existing celilo-management installations:
- Continue working unchanged with `celilo system init` style setup.
- Can opt into the module-based mgmt by running `celilo module import
  celilo-mgmt && celilo module adopt-self`. The `adopt-self` action is
  the migration: it reads the current `system init`-created config and
  populates the module's variables, then writes the module's manifest
  to the DB without re-running setup.
- Old `install.sh` stays at celilo.computer for at least one major
  version cycle.

## Testing Strategy

- **Fresh-box bootstrap**: e2e test that spins up a vanilla Ubuntu
  container, runs `curl bootstrap.sh | bash`, asserts the resulting
  box can `celilo module deploy homebridge` to a separate target.
- **Backup/restore round-trip**: deploy a few modules, take a backup,
  reset the box, restore from backup, assert every module is still
  marked deployed and `celilo module deploy --dry-run` says "no
  changes."
- **Adopt-self migration**: an existing `system init`-style box runs
  `celilo module adopt-self`, then operates entirely via the module
  path. No state change.

## Open Questions

- **Can `bun` itself be apt-installable?** Today it's installed via
  bun's own curl-pipe script. There's an unofficial Ubuntu PPA but it
  lags. For v1 the `bootstrap.sh` keeps using bun's installer. Long
  term: maybe a celilo-managed apt source that mirrors bun.

- **What if the operator's OS isn't supported by the bootstrap?**
  Probably: bootstrap.sh prints "your OS isn't auto-supported; install
  bun manually then run `bun add -g @celilo/cli` and `celilo module
  import celilo-mgmt`." Fall back to manual.

- **Where does docker live?** Some operators run rootless docker;
  some use podman. The celilo-mgmt module's Ansible role can detect
  and adapt, but this is a non-trivial surface. Probably v2.

- **macOS package management.** brew is the obvious choice. The
  module's Ansible role needs to be brew-aware on Darwin, apt-aware
  on Debian/Ubuntu, etc. Ansible's `package` module handles a lot of
  this; some bits stay OS-specific.

## Critical Files

**New:**
- `modules/celilo-mgmt/manifest.yml`
- `modules/celilo-mgmt/ansible/roles/celilo-mgmt/` (tasks for bun,
  docker, ansible, terraform install + daemon setup)
- `modules/celilo-mgmt/hooks/on_install.sh`
- `modules/celilo-mgmt/hooks/on_backup.sh`
- `modules/celilo-mgmt/hooks/on_restore.sh`
- `modules/celilo-mgmt/hooks/on_upstream_publish.sh` (the build-bus
  reaction hook)
- `modules/celilo-website/site/public/bootstrap.sh` (replaces or
  augments install.sh)
- `apps/celilo/src/cli/commands/bootstrap.ts` (no-op; the work is in
  bootstrap.sh + the module deploy)
- `apps/celilo/src/cli/commands/backup.ts`,
  `apps/celilo/src/cli/commands/restore.ts`

**Modified:**
- `apps/celilo/src/cli/commands/system-init.ts` — print deprecation
  message + forward.
- `modules/celilo-website/site/public/install.sh` — eventually
  remove or alias to bootstrap.sh.

**Eventually removed:**
- The hand-rolled `celilo system init` interview code.

## Related

- [[v2/SYSTEM_BACKUP_TERRAFORM_STATE.md]] — the backup mechanism the
  user referenced; mgmt module's `on_backup` hook is its entry point.
- [[v2/BUILD_BUS.md]] — the mgmt module is the canonical bus
  subscriber.
- [[v2/PUBLILO_CLI.md]] — the publish CLI's Phase 3 global-update logic
  becomes a special case of the mgmt module's
  `on_upstream_publish` hook.
- [[v2/MODULES_SHIP_E2E_FIXTURES.md]] — celilo-mgmt should ship its own
  e2e fixture (a "I am a management server" simulator) so it can be
  exercised in the simulated internet just like any other module.
- [[project-management-as-netapp]] — the project-memory entry that
  captures this vision in summary form.
