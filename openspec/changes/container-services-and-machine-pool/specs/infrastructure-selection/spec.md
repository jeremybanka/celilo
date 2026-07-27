## ADDED Requirements

### Requirement: Infrastructure selection prefers a container service, falls back to the machine pool

When generating a module's infrastructure, celilo SHALL select a host for the module's
zone by preferring an available container service, falling back to the machine pool when no
container service serves that zone, and failing with an actionable error when neither is
available.

#### Scenario: Container service preferred when both exist

- **WHEN** both a container service and an available machine serve the module's zone
- **THEN** celilo SHALL select the container service

#### Scenario: Machine-pool fallback

- **WHEN** no container service serves the module's zone but an available machine does
- **THEN** celilo SHALL select a machine from the pool and skip terraform provisioning

#### Scenario: No infrastructure available

- **WHEN** neither a container service nor a machine serves the module's zone
- **THEN** celilo SHALL fail with an error guiding the operator to `celilo service add` or `celilo machine add`

### Requirement: Machine-pool selection is capacity-aware

When falling back to the machine pool, celilo SHALL only select a machine that has enough
remaining CPU, memory, and disk after accounting for modules already assigned to it, and
SHALL support multiple modules co-located on one machine.

#### Scenario: Over-allocated machine excluded

- **WHEN** a machine's remaining capacity (after already-assigned modules) is below the module's `requires.system` floor
- **THEN** celilo SHALL NOT select that machine

#### Scenario: Second module co-located when room remains

- **WHEN** a machine already hosts one module and still has capacity for another
- **THEN** celilo SHALL allow assigning the second module to that machine

### Requirement: Well-known capabilities enforce their required zone

A module that provides a well-known capability SHALL declare the zone that capability
requires; celilo SHALL reject the module at import and at generate if its declared zone does
not match. Modules that provide no well-known capability SHALL be free to declare any zone.

#### Scenario: Mismatched zone rejected

- **WHEN** a module provides `dns_external` but declares a zone other than `external`
- **THEN** celilo SHALL reject it with an error naming the required zone

#### Scenario: Matching zone accepted

- **WHEN** a module provides `public_web` and declares zone `dmz`
- **THEN** celilo SHALL accept the module

#### Scenario: No enforcement for capability-less modules

- **WHEN** a module provides no well-known capability
- **THEN** celilo SHALL accept any zone it declares

### Requirement: Proxmox configuration lives in a container service, not system_config

celilo SHALL store Proxmox connection settings as a `container_services` entry rather than
in `system_config`, SHALL provide a migration that moves existing `system_config.proxmox.*`
settings into such an entry, and SHALL no longer prompt for Proxmox during `system init`.

#### Scenario: Migration moves legacy Proxmox config

- **WHEN** an installation with legacy `system_config.proxmox.*` runs the migration
- **THEN** celilo SHALL create a Proxmox container-service entry from those settings
- **AND** existing modules SHALL continue to deploy against it

#### Scenario: System init no longer requires Proxmox

- **WHEN** an operator runs `celilo system init`
- **THEN** celilo SHALL NOT prompt for Proxmox settings
- **AND** SHALL guide the operator to run `celilo service add proxmox`
