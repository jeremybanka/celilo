## ADDED Requirements

### Requirement: Payload-sourced module version

`manifest.yml#version` SHALL denote the version of the payload the module delivers, and it
SHALL be *sourced* from a real thing rather than hand-asserted. The `+N` suffix SHALL remain
the recipe revision (packaging changed, payload unchanged). The capability-contract semver
SHALL continue to live in `provides.capabilities[].version` and SHALL NOT be carried by
`manifest.yml#version`.

#### Scenario: Payload bump propagates

- **WHEN** a wrapper module's upstream pin changes (e.g. Caddy 2.8.4 → 2.8.5)
- **THEN** `manifest.yml#version` SHALL change to the new payload version
- **AND** the registry SHALL see a newer release and the fleet SHALL be eligible to upgrade

#### Scenario: Recipe-only change

- **WHEN** only the packaging/recipe changes and the payload is unchanged
- **THEN** `manifest.yml#version` SHALL stay the same and `+N` SHALL increment
- **AND** the release SHALL still propagate, ordered by `+N`

### Requirement: Declared version source

Every module SHALL declare a `version_source` whose `kind` is one of `pin`, `changeset`, or
`recipe`. `pin` modules SHALL ship a resolver that reads the same pin the module deploys.
`changeset` modules SHALL author the version via `.changeset/*.md` consumed by the standard
celilo mechanism. `recipe` modules SHALL carry no meaningful semver and be ordered by `+N`.
An unmigrated module with no declaration SHALL default to `recipe`.

#### Scenario: Pin resolver matches the deployed pin

- **WHEN** a `pin`-kind module's resolver runs
- **THEN** it SHALL return the same upstream version the module installs, so `version`
  equals what is installed by construction

#### Scenario: Unmigrated module defaults to recipe

- **WHEN** a module manifest declares no `version_source`
- **THEN** celilo SHALL treat it as `kind: recipe` and preserve today's ordering behaviour

### Requirement: Stamp and drift-check verbs

`celilo module version` SHALL run the declared resolver and write the resolved version into
`manifest.yml#version`. `celilo module check` SHALL run the resolver and fail when the
manifest version has drifted from the resolved source. This drift check SHALL replace the
prior `checkModuleStale` source-after-manifest heuristic.

#### Scenario: Stamp writes the resolved version

- **WHEN** an operator runs `celilo module version` on a `pin` module
- **THEN** celilo SHALL resolve the upstream pin and write it into `manifest.yml#version`

#### Scenario: Drift fails the check

- **WHEN** a `pin` module's deployed pin was bumped but `manifest.yml#version` was not
- **THEN** `celilo module check` SHALL fail and name the drift

### Requirement: Posture from payload delta

Deploy posture SHALL be derived from the payload semver delta for `pin` and `changeset`
modules. `recipe`-kind and `+N`-only changes SHALL default to a fast deploy, and a risky
recipe change SHALL be able to request a safe deploy via a per-release posture override.

#### Scenario: Major payload jump requests a safe deploy

- **WHEN** a `pin` module's payload major version increases
- **THEN** the derived posture SHALL be safe (e.g. backup-before-deploy)

#### Scenario: Recipe-only change deploys fast

- **WHEN** only `+N` changes on a module
- **THEN** the default posture SHALL be fast unless a per-release override requests safe
