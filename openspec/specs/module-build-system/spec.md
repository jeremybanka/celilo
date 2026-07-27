# Module Build System

## Purpose

Some modules require compiling custom software before deployment — for example the
Caddy module needs Caddy built with the RFC2136 DNS provider for ACME DNS-01
challenges. The module build system lets a module declare a build step that runs
on the management server in a reproducible Nix environment, executes the build via
an Ansible playbook, records build metadata, and gates generation and deployment
on a successful build.

## Requirements

### Requirement: Manifest build section

A module manifest SHALL be able to declare an optional `build` section describing
its build step. The section SHALL specify whether the build is `required`, the
build `environment` (`nix` or `system`), the `playbook` path, and the expected
`artifacts` (each with `path`, `arch`, and `os`).

#### Scenario: Module declares a build

- **WHEN** a module's manifest includes a `build` section with `required: true`
- **THEN** celilo SHALL treat that module as requiring a build step before it can be
  generated or deployed

### Requirement: Reproducible Nix build environment

When a module's `build.environment` is `nix`, celilo SHALL run the build inside the
isolated, reproducible environment defined by the module's `flake.nix`. The Nix
environment SHALL provide the declared toolchain (e.g. the Go toolchain) without
polluting or depending on the management server's system packages.

#### Scenario: Nix environment used for build

- **WHEN** `celilo module build <id>` runs for a module with `environment: nix`
- **THEN** celilo SHALL enter the module's Nix dev shell before running the build steps

### Requirement: Ansible executes the build

The actual build steps SHALL be expressed as an Ansible playbook
(`build/playbook.yml`) that celilo runs after the environment is prepared. Build
tasks SHALL be idempotent — using `creates:` so an existing artifact is not rebuilt —
and SHALL verify and fail loudly if an expected artifact is not produced.

#### Scenario: Build playbook runs and verifies

- **WHEN** the build environment is ready
- **THEN** celilo SHALL run `ansible-playbook build/playbook.yml`
- **AND** the playbook SHALL fail if the expected build artifact does not exist afterward

### Requirement: module build command

`celilo module build <module-id>` SHALL trigger the module's build: preparing the
environment, running the build playbook, verifying that every declared artifact
exists, and recording the outcome. For a module without a required build it SHALL
report that no build step is needed. On failure it SHALL surface the build log and
exit non-zero.

#### Scenario: Successful build

- **WHEN** an operator runs `celilo module build caddy`
- **THEN** celilo SHALL build the artifact, verify it, and record a successful build
- **AND** report the produced artifacts

#### Scenario: No build required

- **WHEN** an operator runs `celilo module build <id>` for a module with no required build
- **THEN** celilo SHALL report that the module does not require a build step

### Requirement: Import surfaces build requirement

When a module with `build.required: true` is imported, celilo SHALL inform the
operator that a build step is required before deployment and direct them to run
`celilo module build <id>`.

#### Scenario: Import of a build-required module

- **WHEN** `celilo module import` succeeds for a module whose manifest requires a build
- **THEN** celilo SHALL report that the module requires a build step and name the build command

### Requirement: Generation gated on successful build

`celilo module generate` SHALL block for a module with `build.required: true`
unless a successful build is recorded AND the declared artifacts still exist on
disk. If no successful build is recorded, or the artifacts are missing, generation
SHALL fail with a message directing the operator to (re)run the build.

#### Scenario: Generate without a build

- **WHEN** `celilo module generate <id>` runs for a build-required module that has not
  been built successfully
- **THEN** generation SHALL fail and instruct the operator to run `celilo module build <id>`

#### Scenario: Generate with missing artifacts

- **WHEN** the module was built but its recorded artifacts are no longer present
- **THEN** generation SHALL fail and instruct the operator to rebuild

### Requirement: Build metadata is recorded

Celilo SHALL persist build metadata for each build, capturing at least the module
id, module version, build timestamp, the artifact paths, the environment, the
status (`success`, `failed`, or `in_progress`), and the build log for debugging.
Generation SHALL consult this metadata to determine whether a module has been
built.

#### Scenario: Build outcome persisted

- **WHEN** a build finishes
- **THEN** celilo SHALL record its status, artifacts, environment, and log so a later
  `module generate` can determine build readiness

### Requirement: Deployment references the build artifact

The module's deployment playbook SHALL copy the recorded build artifact to its
target location on the deployed system rather than fetching or compiling at deploy
time.

#### Scenario: Artifact deployed

- **WHEN** `celilo module deploy <id>` runs for a built module
- **THEN** the deployment SHALL copy the verified build artifact onto the target system
