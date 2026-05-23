# Management-server backup (celilo-mgmt as the backup carrier)

## Status

**Draft.** 2026-05-20. Captures what `v2/MANAGEMENT_AS_NETAPP.md`
Phase 4 needs: a backup mechanism that snapshots the celilo
management server's own state (DB, Terraform state files per
module, master encryption key), expressed as celilo-mgmt's
`on_backup` hook rather than a parallel pipeline. Implementation
gates Phase 4 of MANAGEMENT_AS_NETAPP and the top-level
`celilo restore` command.

**Guiding principle (set by review):** no special-cased "system
backup" pipeline. There is ONE backup pipeline (`backup-create.ts`
and friends). celilo-mgmt is a module. Its `on_backup` hook
captures the management-server state because that's what
celilo-mgmt models — the management server. Any capability the
hook needs (encryption, in-flight refusal, cross-module file
read) gets added to the general backup framework, not bolted on
the side.

## Context

celilo already has per-module backup: each module's manifest can
declare `on_backup` / `on_restore` hooks that snapshot the module's
own data into a storage destination (local FS or S3). The
homebridge module's accessory DB, the authentik module's session
state — those flow through the existing
`apps/celilo/src/services/backup-create.ts` plumbing.

What's missing today is *a module whose on_backup hook captures the
management server*. The assets at risk:

| Asset                                     | Lives at                                                  | Loss impact |
|-------------------------------------------|-----------------------------------------------------------|-------------|
| celilo DB                                 | `/var/lib/celilo/celilo.db` (or `$CELILO_DB_PATH`)        | Forget every module, machine, service, IPAM allocation. Recoverable by re-deploying everything from manifests, but tedious. |
| Drizzle migrations                        | (schema in code; not data)                                | Re-applied on next CLI run; not real loss. |
| Terraform state                           | `<getModuleStoragePath()>/<module-id>/generated/terraform/terraform.tfstate` (per module) | **Catastrophic.** Lose TF state and celilo no longer knows which Proxmox VMs / DO droplets / VLAN allocations it owns. Existing infra gets ORPHANED: still running, but unmanaged. Re-running `module deploy` provisions fresh resources instead of adopting the orphans. |
| Module source mirror                       | `<getModuleStoragePath()>/<module-id>/source/`            | Reconstructible from the celilo-computer registry, but slow. |
| Master encryption key                     | `~/.celilo/master.key` (or `$CELILO_MASTER_KEY_PATH`)     | All encrypted secrets (in DB + Ansible Vault files) become unreadable. Worse than no backup. |
| Operator SSH key                          | `~/.ssh/id_*`                                             | Reachability to every managed host. Out of scope here (operator-owned). |

The Terraform state is the riskiest. It's celilo's own bookkeeping
for *infrastructure provisioning*, not any single module's runtime
state — which is why it has to be captured by celilo-mgmt
(modeling the management server) rather than by the modules whose
resources the state describes.

User's framing (carried from `v2/MANAGEMENT_AS_NETAPP.md`):

> The management server should have the ability to create a
> backup file. We should use ansible to set up the management
> server: use our hooks to ensure that when we restore backup
> data that all the terraform data is there.

## User's Vision

System backup is **just another module backup**, taken against
celilo-mgmt. The artifact format, storage destinations,
encryption, and CLI surface are shared with every other module
backup. The only thing distinctive: celilo-mgmt's `on_backup` hook
gathers more than its own data — it gathers the celilo DB, every
deployed module's Terraform state, and the master encryption key.

`celilo restore --from <storage-spec>` on a freshly-bootstrapped
box reverses the process: pulls the artifact, decrypts, restores
the DB, lays down every module's TF state, and (optionally)
re-deploys each module to verify state matches reality.

## Design Decisions

1. **One backup pipeline.** celilo-mgmt's `on_backup` hook IS the
   "system backup." There is no parallel `celilo system backup`
   subcommand surface. Operator runs:

   ```
   celilo module backup celilo-mgmt
   ```

   …same shape as `celilo module backup homebridge`. The artifact
   that comes out is structurally identical to any other module
   backup; only the contents differ.

2. **CLI: rename per-module backups to live under `module`.**
   Today's `celilo backup create <module>` becomes
   `celilo module backup <module>`, matching the
   `celilo module config / deploy / health` convention. The
   top-level `celilo backup` namespace goes away (or thins to
   discovery commands like `celilo backup list` that span all
   modules). This is independently desirable cleanup; the
   management-server backup work is the forcing function but not
   the sole motivation.

   Symmetrically, restore is `celilo module restore <module>` for
   per-module flows, with one top-level convenience:
   `celilo restore --from <storage-spec>` (no module arg) which
   restores a celilo-mgmt backup on a freshly-bootstrapped box.

3. **Backup envelope is uniform across all modules.** The output
   format is `<module-id>-backup-<timestamp>.tar.zst.age` for
   every module, including celilo-mgmt. Inside the tar:

   ```
   manifest.json            # schema version, timestamp, host id, module id, contents index
   data/                    # whatever the on_backup hook wrote
   ```

   The celilo-mgmt artifact's `data/` happens to contain
   `celilo.db`, `master.key`, `machine-pool.json`, and a
   `terraform/<module-id>/` tree — but at the envelope level it's
   indistinguishable from any other module's artifact. zstd + age
   apply uniformly.

4. **Encryption is on by default for every module backup.** Age
   passphrase encryption (`age -p` / `age -d -p`) wraps every
   artifact, not just celilo-mgmt's. Reasoning: any module's
   data dir can pick up secrets unintentionally (config snippets,
   tokens cached by tools, etc.); encryption-by-default is the
   safer posture. Operator can opt out per backup with
   `--no-encrypt` if they're certain the data is non-sensitive
   (rare).

   This is a general capability added to `backup-create.ts`, not
   a celilo-mgmt-only feature.

5. **In-flight operation refusal (general).** A backup refuses to
   run while any of these are active, observed via the event bus:
   - `module.deploy.*` (any module mid-deploy)
   - `module.uninstall.*`
   - `module.backup.*` (another backup in progress)
   - `module.restore.*`

   This replaces the earlier per-module Terraform lockfile dance.
   Simpler, generalizes to every backup, and uses infrastructure
   we already have (the event bus has the in-flight registry).
   Error message names the conflicting operation and tells the
   operator to re-run after it completes.

   Same refusal applies to `celilo module restore` — restores
   don't race with deploys either.

6. **Online DB snapshot via SQLite's backup API.** Don't `cp` the
   `.db` file — celilo daemons may be reading from it. Use
   bun:sqlite's backup API (or `sqlite3 .backup`) which produces a
   consistent snapshot of all pages. WAL contents and migration
   state end up in the snapshot atomically. This is celilo-mgmt's
   hook implementation detail; the general backup framework just
   gives the hook a data dir to write into.

7. **Cross-module file access for celilo-mgmt's hook.** The
   on_backup hook contract today gives each module a private data
   dir; celilo-mgmt's hook needs to read OTHER modules' TF state
   directories. Two options:

   - **(Preferred)** Add a typed `backupContext` argument to the
     hook signature that exposes a `listDeployedModules()` +
     `readModuleFile(moduleId, relativePath)` API. Whitelisted
     modules (just celilo-mgmt for now; gated by manifest
     declaration `requires_capabilities: [cross_module_read]`)
     get the broader access; other modules see no-op stubs. Keeps
     the privilege explicit in the manifest.

   - Alternative: pass paths via env vars set by the framework
     when celilo-mgmt is the running module. Less typed, more
     fragile. Rejected.

   Add `cross_module_read` to the capability registry; only
   celilo-mgmt declares it for now.

8. **Manifest schema is JSON, versioned (general).** Every backup
   artifact has a `manifest.json` at the root with a
   `schemaVersion`, timestamp, source host, module id, and a
   contents index. Restore validates the schema version and
   refuses to load an incompatible artifact with an actionable
   error ("created with celilo X.Y; this celilo is X.Z — upgrade
   the source or use celilo X.Y to restore"). This is a general
   backup-framework feature, not a system-backup feature.

9. **Restore is non-destructive when the target is non-empty.**
   `celilo restore` (the top-level fresh-box flow) refuses when:
   - `$CELILO_DB_PATH` exists AND has modules in its `modules` table.
   - Any `<getModuleStoragePath()>/*/generated/terraform/` directory exists.

   Operator passes `--force` to override. The refusal is the
   safety belt against "restored onto a working mgmt server and
   clobbered live state."

   The same refusal pattern extends to `celilo module restore
   <module>` for any module whose data dir is non-empty.

10. **After restore, verify with `terraform plan`.** For each
    restored module's TF state, run `terraform plan`. "No
    changes" = restore is verified. Non-empty plan = restored
    state and actual infrastructure have drifted; surface the
    plan output and stop. Operator decides whether to fix the
    drift or accept it.

11. **Cron-friendly scheduling.** `celilo module backup
    celilo-mgmt` is a one-shot. Recurring backups happen via the
    celilo events dispatcher's cron-like scheduling — and this
    too is a general feature (any module's backup can be
    scheduled), not a celilo-mgmt special. Out of scope for this
    spec; flagged for cross-reference with the events
    `install-daemon` story.

## Implementation Plan

**Phase 1 — General backup framework upgrades.**
- Add `--encrypt` (default true) + `--no-encrypt` to
  `backup-create.ts`. age-passphrase envelope around the tar.zst.
- Add in-flight refusal logic checking the event bus for
  conflicting operations. Same code path used by backup and
  restore.
- Add manifest schemaVersion validation on restore with an
  actionable error.
- Rename CLI: `celilo backup create <module>` →
  `celilo module backup <module>`. Same for list/restore.
  Deprecation banner on the old subcommand (`celilo backup
  create`) for one release before removal.

**Phase 2 — `cross_module_read` capability.**
- New capability `cross_module_read` declared by celilo-mgmt's
  manifest. Capability registry gates which modules can declare
  it (manual allow-list initially: just celilo-mgmt).
- Hook signature extension: on_backup / on_restore receive a
  `backupContext` argument with `listDeployedModules()` and
  `readModuleFile()` / `writeModuleFile()` methods that are
  populated only when the module declared the capability.

**Phase 3 — celilo-mgmt on_backup / on_restore hooks.**
- `modules/celilo-mgmt/scripts/on_backup.ts` — gathers celilo DB
  via SQLite backup API, copies every module's TF state via
  `backupContext.readModuleFile()`, writes the master.key file
  + machine-pool.json into the data dir, returns. Framework
  handles the tar/zstd/age envelope.
- `modules/celilo-mgmt/scripts/on_restore.ts` — reverses the
  above: writes celilo.db back to `$CELILO_DB_PATH` (after the
  framework has confirmed non-destructive criteria), writes
  master.key back, writes each module's TF state into its
  `generated/terraform/` directory via
  `backupContext.writeModuleFile()`. Runs Drizzle migrations on
  the restored DB.

**Phase 4 — `celilo restore` top-level convenience.**
- Wraps `celilo module restore celilo-mgmt` with the
  fresh-bootstrap ergonomics:
  ```
  curl -fsSL https://celilo.computer/bootstrap.sh | bash
  celilo restore --from <storage-spec> --passphrase-file <path>
  ```
- The wrapper handles the chicken-and-egg of "celilo-mgmt isn't
  imported yet so `celilo module restore celilo-mgmt` would
  error": it imports the module first, then runs restore.
- Includes the post-restore `terraform plan` verification loop.

**Phase 5 — Scheduled backups via events daemon.**
- Once the events daemon supports cron-like scheduling, allow
  any module's backup to be scheduled. Wire celilo-mgmt as the
  obvious first consumer. Out of scope for this spec.

## Testing Strategy

- **Round-trip on an isolated box.** e2e test: deploy a couple of
  modules in the simulator, run
  `celilo module backup celilo-mgmt`, blow away the data dir, run
  `celilo restore --from <local-file>`, assert
  `terraform plan` shows "no changes" on every restored module.
- **In-flight refusal.** Start a long-running deploy (or simulate
  by emitting a `module.deploy.started` event without the
  matching `.completed`). Attempt
  `celilo module backup celilo-mgmt`. Assert refusal + the error
  message names the conflicting op.
- **Encryption round-trip.** Create with passphrase A, attempt
  restore with passphrase B → restore fails. Restore with A →
  succeeds.
- **Encryption-by-default for non-system module.** Create a
  homebridge backup without passing `--no-encrypt`; assert the
  artifact is age-encrypted. (General-framework regression test.)
- **Manifest schema drift.** Restore an old-schema-version tar →
  refuses with an actionable message.
- **Refusal-when-not-empty.** Restore against a non-empty DB
  without `--force` → refuses. With `--force` → succeeds.
- **CLI rename deprecation.**
  `celilo backup create <module>` prints the deprecation banner
  pointing at `celilo module backup <module>`, then runs.

## Open Questions

(Pre-review questions; answers folded in inline.)

- **Streaming vs build-then-upload?** Build-then-upload is fine
  for a 50-module homelab (<500MB compressed). Defer streaming
  until someone hits the wall.
- **Restore selectivity?** All-or-nothing is fine. Not pursuing
  partial restores in v1.
- **Cross-machine restore?** Defer. Operator running
  `celilo machine rename` post-restore is acceptable for now;
  revisit if it becomes a real workflow.
- **State migrations on restore?** The restore pipeline runs
  Drizzle migrations as its final step before declaring success.
  Handled.
- **Passphrase escrow?** Operator's password manager. Document
  loudly in the `celilo module backup` help text. Not solving
  here.
- **Terraform state file growth?** Some providers (Proxmox in
  particular) bloat state with computed fields. Surface a
  per-module size metric in the manifest so a future
  TF-state-cleanup task has a number to point at.

(New question from this design pass.)

- **Should `cross_module_read` be a coarser permission?** Today
  the design proposes a single capability that grants read +
  write across modules. Could split into separate
  `cross_module_read` and `cross_module_write` capabilities if
  there's a future module that needs read-only access (e.g., an
  audit module). YAGNI until we have a second consumer.

- **`cross_module_read` is currently architectural, not OS-enforced.**
  Hooks today run inside the celilo CLI process — they have the
  same uid + fd table + filesystem access as celilo itself. A
  malicious module could `readFileSync('/var/lib/celilo/modules/<other>/...')`
  directly and bypass the privilege; the validator only catches
  modules that *declare* the access. What the privilege actually
  buys: (1) a manifest declaration auditors can read, (2) a
  framework-laid-out staging dir so well-behaved modules don't
  have to know the internal storage layout, (3) atomic write-back
  with rollback on restore. Real isolation would require moving
  hooks into subprocesses with explicit filesystem chroots /
  namespaces / uid switching — a much bigger lift. Today's model
  treats hooks as trusted code that the operator imported.
  Flagged here so the gap doesn't get forgotten if security
  posture later tightens (a celilo Phase 1 concern, not Phase 0).

## Critical Files (eventual)

**New:**
- `modules/celilo-mgmt/scripts/on_backup.ts`
- `modules/celilo-mgmt/scripts/on_restore.ts`
- `apps/celilo/src/cli/commands/restore.ts` (top-level
  fresh-bootstrap convenience wrapper)
- `apps/celilo/src/services/backup-encrypt.ts` (age wrapper; pure
  where possible)
- `apps/celilo/src/services/backup-context.ts` (the
  `cross_module_read`-gated API exposed to hooks)
- Test fixtures under
  `apps/celilo/test-integration/celilo-mgmt-backup/`.

**Modified:**
- `apps/celilo/src/services/backup-create.ts` — encryption,
  in-flight refusal, manifest schemaVersion.
- `apps/celilo/src/services/backup-restore.ts` — schemaVersion
  validation, non-destructive refusal, post-restore TF plan
  verification, Drizzle migrations on restored DB.
- `apps/celilo/src/cli/commands/backup.ts` — rename to live
  under `module`, deprecation banner on the old surface.
- `apps/celilo/src/manifest/contracts/v1.ts` — register the
  `cross_module_read` capability.
- `modules/celilo-mgmt/manifest.yml` — declare on_backup +
  on_restore hooks + `cross_module_read` capability.

## Related

- [[v2/MANAGEMENT_AS_NETAPP.md]] Phase 4 — the consumer of this
  spec; celilo-mgmt's on_backup/on_restore hooks defined here.
- [[v2/BUILD_BUS.md]] — recurring backup events should fire on
  the bus (`backup.created.<module>`) so a remote watchtower can
  detect missed backups.
- [[v2/CI_PIPELINE.md]] — CI workflows can drive scheduled
  backups via the forgejo runner once that infra lands.
- `apps/celilo/src/services/backup-create.ts` — the per-module
  backup pipeline this spec extends (no parallel pipeline).
