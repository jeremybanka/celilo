# Management-Server Backup

## Purpose

The celilo management server's own state — the celilo DB, every deployed
module's Terraform state, the master encryption key, and the machine pool — is
captured as an ordinary module backup taken against the `celilo-mgmt` module,
not through a parallel "system backup" pipeline. celilo-mgmt's `on_backup` hook
gathers this cross-cutting state so a crashed management box can be recovered on
a freshly-bootstrapped host. Any general capability the hook needs (encryption,
in-flight refusal, cross-module file access, schema versioning) is added to the
one shared backup framework rather than bolted on the side.

## Requirements

### Requirement: Single backup pipeline

There SHALL be exactly one backup pipeline. The management-server backup SHALL
be produced by celilo-mgmt's `on_backup` hook invoked through the ordinary
per-module backup flow — `celilo module backup celilo-mgmt` — with the same
shape as backing up any other module. There SHALL be no separate
`celilo system backup` subcommand. The resulting artifact SHALL be structurally
identical to any other module's backup; only its contents differ.

#### Scenario: System backup is a module backup

- **WHEN** an operator runs `celilo module backup celilo-mgmt`
- **THEN** celilo SHALL run the standard per-module backup pipeline, invoking
  celilo-mgmt's `on_backup` hook
- **AND** the produced artifact SHALL use the same envelope as any other module
  backup

### Requirement: Backup CLI lives under `module`

Per-module backup and restore commands SHALL live under the `module` command
tree: `celilo module backup <module>` and `celilo module restore <module>`,
matching the `celilo module config / deploy / health` convention. The old
`celilo backup create <module>` surface SHALL print a deprecation banner
pointing at the new command for one release before removal. One top-level
convenience SHALL remain: `celilo restore --from <storage-spec>` (no module
argument), which restores a celilo-mgmt backup on a freshly-bootstrapped box.

#### Scenario: Deprecated backup command warns

- **WHEN** an operator runs `celilo backup create <module>`
- **THEN** the command SHALL print a deprecation banner pointing at
  `celilo module backup <module>` and then run

#### Scenario: Top-level restore for fresh box

- **WHEN** an operator runs `celilo restore --from <storage-spec>` with no
  module argument on a freshly-bootstrapped box
- **THEN** celilo SHALL restore the celilo-mgmt backup, importing the
  celilo-mgmt module first if it is not yet imported

### Requirement: Uniform backup envelope

Every backup artifact, including celilo-mgmt's, SHALL use the same envelope:
`<module-id>-backup-<timestamp>.tar.zst.age`. Inside the tar SHALL be a
`manifest.json` at the root (schema version, timestamp, source host id, module
id, and a contents index) and a `data/` directory holding whatever the
`on_backup` hook wrote. zstd compression and age encryption SHALL apply
uniformly across all modules.

#### Scenario: Envelope is module-agnostic

- **WHEN** any module backup is produced
- **THEN** the artifact SHALL contain a root `manifest.json` and a `data/`
  directory and be named `<module-id>-backup-<timestamp>.tar.zst.age`
- **AND** at the envelope level a celilo-mgmt artifact SHALL be indistinguishable
  from any other module's artifact

### Requirement: Encryption on by default

Age passphrase encryption SHALL wrap every module backup artifact by default,
not just celilo-mgmt's. The operator MAY opt out per backup with `--no-encrypt`
when certain the data is non-sensitive. This encryption is a general capability
of the shared backup framework, not a celilo-mgmt-only feature.

#### Scenario: Default backup is encrypted

- **WHEN** an operator runs a module backup without `--no-encrypt`
- **THEN** the resulting artifact SHALL be age passphrase-encrypted

#### Scenario: Wrong passphrase fails restore

- **WHEN** a backup was created with one passphrase and restore is attempted
  with a different passphrase
- **THEN** the restore SHALL fail

### Requirement: In-flight operation refusal

A backup SHALL refuse to run while any conflicting operation is active, observed
via the event bus: any `module.deploy.*`, `module.uninstall.*`,
`module.backup.*` (another backup in progress), or `module.restore.*`. The same
refusal SHALL apply to restore. The error message SHALL name the conflicting
operation and tell the operator to re-run after it completes. This refusal is a
general framework feature shared by backup and restore.

#### Scenario: Backup refuses during a deploy

- **WHEN** an operator starts a backup while a `module.deploy.*` operation is
  in flight
- **THEN** the backup SHALL refuse and the error SHALL name the conflicting
  operation

### Requirement: Online DB snapshot

The celilo DB SHALL be captured with SQLite's online backup API (e.g.
bun:sqlite's backup API or `sqlite3 .backup`), never a raw file copy, so that a
consistent snapshot of all pages — including WAL contents and migration state —
is produced atomically while celilo daemons may still be reading the DB.

#### Scenario: DB captured consistently while in use

- **WHEN** celilo-mgmt's `on_backup` hook captures the celilo DB
- **THEN** it SHALL use SQLite's online backup API to produce an atomic,
  consistent snapshot rather than copying the `.db` file

### Requirement: Cross-module file access for celilo-mgmt

celilo-mgmt's backup hook SHALL be able to read and write other modules'
Terraform-state directories, which the private per-module data dir does not
allow. The `on_backup` / `on_restore` hook signature SHALL provide a typed
`backupContext` argument exposing `listDeployedModules()`,
`readModuleFile(moduleId, relativePath)`, and `writeModuleFile(...)`. This
broader access SHALL be gated by a `cross_module_read` capability declared in
the module manifest; the capability registry SHALL restrict which modules may
declare it (an allow-list containing only celilo-mgmt initially). Modules that
do not declare the capability SHALL receive no-op stubs.

#### Scenario: Whitelisted module reads other modules' state

- **WHEN** celilo-mgmt (which declares `cross_module_read`) runs its `on_backup`
  hook
- **THEN** `backupContext.listDeployedModules()` and `readModuleFile(...)` SHALL
  give it access to other modules' Terraform state

#### Scenario: Undeclared module gets no cross-module access

- **WHEN** a module that has not declared `cross_module_read` runs a backup hook
- **THEN** the cross-module `backupContext` methods SHALL be no-op stubs

### Requirement: celilo-mgmt captures management-server state

celilo-mgmt's `on_backup` hook SHALL gather, into its data dir: the celilo DB
(via the online snapshot API), every deployed module's Terraform state (via
`backupContext.readModuleFile()`), the master encryption key, and the machine
pool. celilo-mgmt's `on_restore` hook SHALL reverse this: write the celilo DB
back to its configured path, write the master key back, write each module's
Terraform state into its `generated/terraform/` directory via
`backupContext.writeModuleFile()`, and run Drizzle migrations on the restored DB
as the final step.

#### Scenario: Backup gathers cross-cutting state

- **WHEN** celilo-mgmt's `on_backup` hook runs
- **THEN** its data dir SHALL contain the celilo DB, the master encryption key,
  the machine pool, and each deployed module's Terraform state

#### Scenario: Restore lays state back down and migrates

- **WHEN** celilo-mgmt's `on_restore` hook runs
- **THEN** it SHALL write the DB and master key back, restore each module's
  Terraform state into its `generated/terraform/` directory, and run Drizzle
  migrations on the restored DB

### Requirement: Versioned manifest schema validation

Every backup artifact SHALL carry a versioned `manifest.json` with a
`schemaVersion`. On restore, celilo SHALL validate the schema version and refuse
to load an incompatible artifact with an actionable error naming the creating
celilo version and the current one. This is a general backup-framework feature.

#### Scenario: Incompatible schema refuses restore

- **WHEN** an operator restores an artifact whose manifest `schemaVersion` is
  incompatible with the running celilo
- **THEN** the restore SHALL refuse with an actionable error naming both versions

### Requirement: Non-destructive restore

Restore SHALL be non-destructive when the target is non-empty. The top-level
`celilo restore` fresh-box flow SHALL refuse when `$CELILO_DB_PATH` exists and
its `modules` table is non-empty, or when any module's
`generated/terraform/` directory exists. The same refusal pattern SHALL extend
to `celilo module restore <module>` for any module whose data dir is non-empty.
The operator MAY pass `--force` to override.

#### Scenario: Restore onto a populated box refuses

- **WHEN** an operator runs `celilo restore` and the target DB has modules or a
  module Terraform-state directory exists
- **THEN** the restore SHALL refuse unless `--force` is supplied

### Requirement: Post-restore Terraform verification

After a restore, celilo SHALL run `terraform plan` for each restored module's
Terraform state. A "no changes" plan SHALL be treated as verification that the
restored state matches reality. A non-empty plan SHALL surface the plan output
and stop, leaving the operator to decide whether to fix the drift or accept it.

#### Scenario: Drift after restore surfaces the plan

- **WHEN** a restored module's `terraform plan` shows changes
- **THEN** celilo SHALL surface the plan output and stop rather than silently
  proceed
