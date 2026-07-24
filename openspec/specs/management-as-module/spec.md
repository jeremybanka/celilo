# Management Server as a Celilo Module

## Purpose

The celilo management server is itself a first-class celilo module
(`celilo-mgmt`), deployed and managed through the same module toolchain
(Ansible, capability resolution, hooks, backup/restore, module-config
interview) as every other module. This eliminates the bespoke `install.sh` +
`celilo system init` bootstrap paths so that provisioning, recovering, or
duplicating a management server reuses the ordinary module lifecycle instead of
hand-rolled code.

## Requirements

### Requirement: celilo-mgmt is a real module

The management server SHALL be modeled as a real celilo module
(`modules/celilo-mgmt/`) with the same layout as any other module — a
`manifest.yml`, an `ansible/` role, and optionally `terraform/`. Its entire
configuration (DB path, default DNS, secrets, daemon setup, directory layout,
backup schedule) SHALL be declared in its manifest and resolved through the
same capability and interview system every other module uses.

The module's manifest SHALL declare: the system packages it needs (bun, docker,
ansible, terraform), the celilo daemon services that run on a management box,
the directory layout it establishes, its backup hooks, its daemon
health-check hooks, and its local-DB migration hooks.

#### Scenario: Management config lives in the module manifest

- **WHEN** an operator configures a management server
- **THEN** its DB path, default DNS, secrets, and daemon setup SHALL be resolved
  from `modules/celilo-mgmt/manifest.yml` through the standard module-config
  interview
- **AND** no separate bespoke configuration path SHALL be required

#### Scenario: Management server provisioned via Ansible

- **WHEN** the celilo-mgmt module is deployed to a system
- **THEN** its Ansible role SHALL install the required system packages
  (bun, docker, ansible, terraform), establish the directory layout, and set up
  the celilo daemon — using the same Ansible tooling used to deploy any other
  module

### Requirement: Bootstrap reduces to a minimal one-liner

Bringing up a management server SHALL reduce to a single bootstrap command
(`curl -fsSL https://celilo.computer/bootstrap.sh | bash`) whose only job is the
irreducible minimum needed before `celilo` can run at all.

The bootstrap script SHALL: detect the OS; install only the dependencies needed
to run celilo (notably `bun`, via its official installer); install just the CLI
(`@celilo/cli`); import the `celilo-mgmt` module from celilo.computer; and
deploy `celilo-mgmt` to localhost. Everything else — installing docker /
ansible / terraform, setting up the daemon, initializing the DB, running the
module-config interview — SHALL be performed by the celilo-mgmt module's own
deploy, not by the bootstrap script.

#### Scenario: Fresh box bootstrap

- **WHEN** an operator runs the bootstrap one-liner on a fresh supported OS
- **THEN** the script SHALL install bun and the celilo CLI, import celilo-mgmt,
  and deploy it to localhost
- **AND** the resulting box SHALL be able to deploy other modules to separate
  targets

#### Scenario: Unsupported OS falls back to manual

- **WHEN** the bootstrap script runs on an OS it cannot auto-support
- **THEN** it SHALL print manual instructions (install bun, then
  `bun add -g @celilo/cli` and `celilo module import celilo-mgmt`) rather than
  fail silently

### Requirement: celilo system init is deprecated

The hand-rolled `celilo system init` interview SHALL be deprecated. Its
responsibilities SHALL migrate to the celilo-mgmt module: DB creation and
migration to the module's `on_install` hook; the interactive interview to the
standard module-config interview; self-registration as a machine to the
`on_install` hook (creating the module's own row in the machines table); and
TLS/secret generation to the module's secret hooks.

During migration, `celilo system init` SHALL remain as a no-op shim that prints
a deprecation message directing the operator to `celilo bootstrap` or to deploy
the celilo-mgmt module.

#### Scenario: system init prints deprecation

- **WHEN** an operator runs `celilo system init`
- **THEN** the command SHALL print a deprecation notice pointing at the new flow
  and SHALL NOT run the old bespoke interview

#### Scenario: on_install initializes the database

- **WHEN** the celilo-mgmt module's `on_install` hook runs on a fresh box
- **THEN** it SHALL create the celilo DB at the configured path and run
  migrations
- **AND** it SHALL register the management host as a machine in the machines table

### Requirement: celilo-mgmt declares capabilities

The celilo-mgmt module SHALL participate in the capability system like any other
module. It SHALL `provide` the `event-bus` capability (so other modules on the
same system can subscribe) and the `module-deploy-worker` capability (the daemon
that consumes publish events and deploys updated modules). It SHALL `require`
the `container-service` capability (wiring up the operator's Proxmox or similar)
and the `dns-internal` capability (so the management host has a stable internal
name).

#### Scenario: Capability wiring resolved at deploy

- **WHEN** the celilo-mgmt module is deployed
- **THEN** celilo SHALL resolve its `requires` (container-service, dns-internal)
  and expose its `provides` (event-bus, module-deploy-worker) through the same
  capability resolution used for any module

### Requirement: Backup and restore are first-class

The celilo-mgmt module SHALL expose `on_backup` / `on_restore` hooks that
capture the management-server state (the celilo DB, every module's Terraform
state, the master encryption key, and the machine pool). Recovering a crashed
management box SHALL be achievable by bootstrapping a fresh box and then running
`celilo restore --from <backup-spec>`. The backup/restore mechanism SHALL reuse
the general per-module backup pipeline rather than a parallel one.

#### Scenario: Recover a management server from backup

- **WHEN** an operator bootstraps a fresh box and runs
  `celilo restore --from <backup-spec>`
- **THEN** the management-server state SHALL be restored via the celilo-mgmt
  module's `on_restore` hook

### Requirement: Multiple management servers via bootstrap and restore

Standing up an additional or standby management server SHALL be achievable by
running the bootstrap one-liner on the new box and then
`celilo restore --from <primary-backup>`, yielding an identical configuration
ready to operate.

#### Scenario: Hot-standby management server

- **WHEN** an operator bootstraps a standby box and restores from the primary's
  backup
- **THEN** the standby SHALL come up with configuration identical to the primary

### Requirement: adopt-self migration for existing installs

An existing `system init`-style management installation SHALL be able to opt
into the module-based model via `celilo module import celilo-mgmt` followed by a
`celilo module adopt-self` action. `adopt-self` SHALL read the current
`system init`-created configuration, populate the celilo-mgmt module's
variables, and write the module's manifest to the DB — without re-running setup
and without changing the running system's state.

#### Scenario: Existing install adopts the module

- **WHEN** an existing management install runs `celilo module adopt-self`
- **THEN** its current configuration SHALL be read into the celilo-mgmt module's
  variables and the module recorded in the DB
- **AND** the system SHALL thereafter operate entirely through the module path
  with no state change
