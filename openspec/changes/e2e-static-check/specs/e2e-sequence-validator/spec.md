## ADDED Requirements

### Requirement: Pre-flight validation aborts before Docker

`net.runCeliloSequence(steps)` SHALL validate the whole sequence against manifest data before
any container is started. It SHALL walk the steps in order, maintaining a model of celilo
state (imported set, deployed set, per-module config and secret sets, approved-aspect set),
collect **every** violation without short-circuiting, and — if any exist — throw a single
error naming each offending step index, its original line, and a concrete suggested fix. If
the sequence is clean, it SHALL run each step the way `net.celilo()` runs it today.

#### Scenario: Violations reported before spin-up

- **WHEN** a sequence contains ordering/config violations
- **THEN** the validator SHALL throw before `docker compose up`, listing all violations at once
- **AND** no containers SHALL have been started

#### Scenario: Clean sequence runs normally

- **WHEN** a sequence has no violations
- **THEN** each step SHALL execute through the existing `net.celilo()` path

### Requirement: Capability-ordering rules

The validator SHALL reject a `module import` whose manifest requires a capability that no
prior imported module provides, and a `module deploy` whose manifest requires a capability
that no prior *deployed* module provides. Each violation SHALL name the missing capability and
suggest the step to insert.

#### Scenario: Import before its provider

- **WHEN** a step imports a module requiring capability `dns_registrar` and no earlier step
  imported a provider of it
- **THEN** the validator SHALL report the violation and suggest inserting the provider's
  `module import` before this step

#### Scenario: Deploy before its provider is deployed

- **WHEN** a step deploys a module requiring capability `dns_registrar` and no earlier step
  *deployed* a provider of it
- **THEN** the validator SHALL report the violation and suggest inserting the provider's
  `module deploy` before this step

### Requirement: Required config, secrets, and aspect approval

The validator SHALL reject a `module deploy` when a manifest-declared required user config
value or required user secret has not been staged by an earlier step, and SHALL reject a
`module import` of a module declaring `base_module_aspect` that lacks `--accept-aspects` in a
non-interactive sequence.

#### Scenario: Deploy without required config

- **WHEN** a step deploys a module with an unset required user-config variable
- **THEN** the validator SHALL report which config key is missing and suggest a `module config
  set` before the deploy

#### Scenario: Import an aspect module without acceptance

- **WHEN** a step imports a `base_module_aspect` module without `--accept-aspects`
- **THEN** the validator SHALL report that the non-interactive prompt would hang and suggest
  adding `--accept-aspects`

### Requirement: Manifest loading from the mounted repo

The validator SHALL read manifests from `<repo>/modules/<id>/manifest.yml` in the test
process. For a module published from a local path in the sequence, it SHALL read that module's
manifest from its local path rather than the registry.

#### Scenario: Local module resolved from its path

- **WHEN** a sequence publishes a module from a local path and later imports/deploys it
- **THEN** the validator SHALL validate against the manifest at that local path, not a registry copy
