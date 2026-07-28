## MODIFIED Requirements

### Requirement: Zone network details live in system configuration

A zone's network details (subnet, gateway, VLAN) SHALL be stored as system
configuration, keyed by zone role (`network.<zone>.subnet` / `.gateway` /
`.vlan`). The segmented zones (`dmz` / `app` / `secure`) network details SHALL
be supplied through a firewall module's `zones` configuration and written to
system config on install so celilo can place modules and infer a system's zone.
The control plane SHALL occupy either the `internal` zone or `secure-mgmt`;
celilo SHALL determine which from where `celilo-mgmt` is deployed, rather than
assuming `internal` is the management network's own segment. Concrete subnets
SHALL come from operator configuration, never a literal pinned to a zone role.

#### Scenario: Segmented zone details recorded on firewall install

- **WHEN** a firewall module declaring `zones` for `dmz`/`app`/`secure` is deployed
- **THEN** each zone's subnet/gateway/VLAN SHALL be written to `network.<zone>.*` system config
- **AND** modules can subsequently be placed into those zones by role

#### Scenario: Control plane on a dedicated management network

- **WHEN** `celilo-mgmt` is deployed in `secure-mgmt` rather than `internal`
- **THEN** celilo SHALL treat the `secure-mgmt` subnet as the control-plane network
- **AND** `internal` SHALL retain its own meaning as the semi-trusted LAN

## ADDED Requirements

### Requirement: Firewall onboarding records the management network

Firewall onboarding SHALL establish which network the celilo management server occupies, alongside the segmented zone subnets it already records. The value SHALL be derived from the management server's own address where possible, rather than asked cold.

#### Scenario: Onboarding captures the control-plane network

- **WHEN** firewall onboarding records the segmented zone subnets
- **THEN** it SHALL also record the management server's network

#### Scenario: Derived rather than asked

- **WHEN** the management server's address is known
- **THEN** onboarding SHALL propose the corresponding network instead of requiring the operator to supply it unaided

#### Scenario: Existing install missing the value

- **WHEN** a previously-onboarded deployment has no management network recorded
- **THEN** celilo SHALL report it as an actionable gap rather than failing opaquely later
