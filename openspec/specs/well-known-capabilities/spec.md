# well-known-capabilities Specification

## Purpose
TBD - created by archiving change simplify-module-configuration. Update Purpose after archive.
## Requirements
### Requirement: Well-known capabilities define canonical hostname and required zone

Celilo SHALL maintain a registry of well-known capabilities. Each entry SHALL declare a
`canonical_hostname`, a `required_zone` (one of the placement zones
`internal`/`dmz`/`app`/`secure`/`external`), and a `zone_enforced` flag. When a module
`provides` a well-known capability, Celilo SHALL assign that canonical hostname and
required zone to the module without the user supplying them.

#### Scenario: Providing a well-known capability assigns hostname and zone

- **WHEN** a module declares `provides.capabilities: [{ name: public_web }]`
- **THEN** Celilo SHALL assign the module the canonical hostname (`www`) from the registry
- **AND** SHALL assign the required zone (`dmz`) from the registry
- **AND** the user SHALL NOT need to configure `hostname` or `zone` manually

### Requirement: Enforced zones are not user-overridable

For a well-known capability with `zone_enforced` true, the required zone SHALL be
non-overridable. If a module manifest or user configuration sets a zone that differs
from the capability's `required_zone`, Celilo SHALL reject the operation with an error
that states the security rationale.

#### Scenario: Conflicting zone override is rejected

- **WHEN** a module provides `public_web` (enforced `required_zone: dmz`) but declares zone `app`
- **THEN** Celilo SHALL reject the import
- **AND** the error SHALL name the required zone and its security reason (internet-facing services must be isolated in `dmz`)

#### Scenario: Hostname collision is rejected

- **WHEN** importing a well-known-capability module whose canonical hostname is already taken by another imported module
- **THEN** Celilo SHALL fail with an error naming the conflicting hostname

### Requirement: Module variables are classified so standard modules need no infra config

A module manifest SHALL declare only app-specific values. Infrastructure-tier values —
hostname and zone (from the well-known capability), zone network config (VLAN / gateway
/ subnet), VMID and container IP (IPAM-allocated), inventory keys (auto-derived), and
capability-sourced values — SHALL be supplied by Celilo rather than the user. Modules
MAY declare `resources.vm` defaults (cores / memory / rootfs_size) that the user MAY
override; these are recommended defaults, not canonical deployed-instance sizing.

#### Scenario: A well-known module imports with zero infrastructure config

- **WHEN** a user imports a module that provides a well-known capability and declares `resources.vm` defaults
- **THEN** Celilo SHALL source hostname, zone, network config, VMID, IP, and inventory keys itself
- **AND** the user SHALL only need to supply app-specific values (if any)

