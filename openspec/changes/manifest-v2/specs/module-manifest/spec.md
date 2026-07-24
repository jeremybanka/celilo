## ADDED Requirements

### Requirement: Contract-versioned manifest

Every manifest SHALL declare a `celilo_contract` version, and Celilo SHALL resolve
the manifest shape and the canonical inputs/outputs of each lifecycle hook from an
in-code registry keyed by that version, so hooks no longer redeclare per-manifest
`inputs`/`outputs`. An unsupported contract version SHALL be rejected.

#### Scenario: Hook signatures come from the contract, not the manifest

- **WHEN** a manifest declares `celilo_contract: "1.0"` and a hook with only `script` and `timeout`
- **THEN** the executor SHALL validate that hook's inputs/outputs against the v1.0 contract registry, not against per-manifest arrays

#### Scenario: Unsupported contract version rejected

- **WHEN** a manifest declares a `celilo_contract` version not in the registry
- **THEN** `module import` SHALL fail with an error listing the supported versions

#### Scenario: Declared hook not in the contract

- **WHEN** a manifest declares a hook name that the declared contract version does not define
- **THEN** validation SHALL reject the manifest

### Requirement: Restructured manifest fields

The manifest SHALL remove dead fields (`resources.terraform`, `resources.ansible`,
`backup.estimated_size_mb`), relocate the infrastructure requirement from
`resources.machine` to `requires.machine` (removing the `resources` top-level key),
and rename `variables.declares` → `variables.owns` and `variables.uses` →
`variables.imports`.

#### Scenario: Infrastructure requirement under requires

- **WHEN** a v2 manifest declares its host shape
- **THEN** it SHALL do so under `requires.machine`, and a manifest using the old `resources.machine` or `resources.*` keys SHALL be rejected

#### Scenario: Renamed variable buckets

- **WHEN** a v2 manifest declares its owned config and its imported capability data
- **THEN** it SHALL use `variables.owns` and `variables.imports`; the old `variables.declares` / `variables.uses` names SHALL be rejected

### Requirement: Editor validation via exported JSON Schema

Celilo SHALL export a JSON Schema from the Zod manifest schema to a committed
`schemas/module-manifest.schema.json`, associate it with `modules/*/manifest.yml`
so editors show structural errors and hover docs, and guard against drift with a
CI check and a round-trip test.

#### Scenario: Stale committed schema fails CI

- **WHEN** the Zod manifest schema changes but `schemas/module-manifest.schema.json` is not regenerated
- **THEN** the `check:schema` CI step SHALL fail with a hint to run the export script

#### Scenario: Every manifest agrees across validators

- **WHEN** the round-trip test validates each `modules/*/manifest.yml`
- **THEN** the Zod schema and the exported JSON Schema SHALL accept or reject each manifest identically

### Requirement: Semantic validation tightening

`validateManifest` SHALL enforce cross-field rules the JSON Schema cannot express:
a variable's `derive_from` prefix SHALL match its `source` (a `source: capability`
variable may reference only `$capability:` / `{variable}`, `source: system` only
`$system:` / `{variable}`), and a module referencing a capability's data field
SHALL declare that capability in `requires.capabilities`.

#### Scenario: Mismatched source and derive_from

- **WHEN** a variable declares `source: capability` but `derive_from: "$system:primary_domain"`
- **THEN** `module import` SHALL reject the manifest at import time

#### Scenario: Undeclared capability reference

- **WHEN** a module reads `$capability:dns_registrar.primary_domain` but does not list `dns_registrar` under `requires.capabilities`
- **THEN** validation SHALL reject the manifest

### Requirement: System config excludes capability-owned values

System config SHALL NOT hold values whose natural owner is a capability provider.
`primary_domain` SHALL be owned by the `dns_registrar` capability, and `admin.email`
SHALL be removed and split into an authentik-owned `admin_email` (exposed via the
`auth` capability) and a caddy-local `acme_email`. Well-known capability data
templates SHALL NOT cross-reference other capabilities.

#### Scenario: Primary domain sourced from the capability

- **WHEN** a module needs the primary domain
- **THEN** it SHALL derive it from `$capability:dns_registrar.primary_domain` and declare `dns_registrar` as required, and `$system:primary_domain` SHALL NOT exist

#### Scenario: No DNS registrar, no primary domain

- **WHEN** no `dns_registrar` provider is installed and a module requires the primary domain
- **THEN** `module import` SHALL fail with a clear capability-not-satisfied error rather than falling back to a default domain

#### Scenario: Admin email split into two independent values

- **WHEN** authentik and caddy each need an operator email
- **THEN** authentik SHALL take a `source: user` `admin_email` exposed via the `auth` capability and caddy SHALL take its own `source: user` `acme_email`, with no shared `$system:admin.email` key
