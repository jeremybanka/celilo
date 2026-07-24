## ADDED Requirements

### Requirement: Release e2e runs unattended on a standing builder

An app's release workflow SHALL be able to run its e2e/build job on a dedicated builder VM
that is registered as a Forgejo runner, triggered by a merge with no operator present. The
builder SHALL be sized adequately for the suite so the run is not starved of resources.

#### Scenario: Merge triggers release e2e on the builder

- **WHEN** a PR is merged in an app repo whose release workflow declares the e2e/build job
- **THEN** the job SHALL be dispatched to the standing builder runner
- **AND** it SHALL run to completion without an operator at a TTY

#### Scenario: Builder is sized for the suite

- **WHEN** the release e2e suite runs on the builder
- **THEN** the builder SHALL have sufficient memory/CPU for the suite to complete
- **AND** a failure SHALL NOT be attributable to an under-provisioned builder

### Requirement: App publish clears the stale-manifest gate unattended

An app release workflow that publishes a `.netapp` SHALL pass the stale-manifest preflight
without an interactive prompt. Staleness is either resolved deterministically in CI, or the
gate offers a non-interactive, auditable bypass scoped to CI. The operator's local publish
path SHALL retain the interactive gate unchanged.

#### Scenario: Unattended release publish

- **WHEN** `release.yml` runs `celilo module publish` for a module whose manifest is stale
  relative to its source
- **THEN** the publish SHALL proceed without blocking on the release-touch prompt
- **AND** the resolution or bypass SHALL be recorded auditable

#### Scenario: Operator local publish still gated

- **WHEN** an operator runs `bun run publish` locally against a stale manifest
- **THEN** the interactive stale-manifest gate SHALL still fire (the CI bypass does not
  apply outside CI)

### Requirement: Hands-off merge-to-fleet loop

Merging an app PR SHALL result in the live module being upgraded with no operator keystroke:
the CI builds and publishes a new version, and celilo-mgr's registry poll upgrades the
installed module under its derived deploy posture.

#### Scenario: End-to-end hands-off upgrade

- **WHEN** an app PR is merged and CI publishes a newer `.netapp` version
- **THEN** celilo-mgr's registry poll SHALL detect the newer version for the auto-upgrade
  opted-in module
- **AND** `celilo module upgrade` SHALL run with the posture derived from the version delta
- **AND** the live module SHALL serve the new version with no operator interaction
