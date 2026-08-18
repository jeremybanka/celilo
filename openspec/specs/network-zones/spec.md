# Network Zones

## Purpose

Network zones define the placement and security boundary for every celilo module
deployment. A zone is a celilo placement/security zone — NOT a DNS zone and NOT a
VLAN per se. Zones let celilo enforce security policy declaratively: a capability
can require that its provider be deployed in a specific zone, and celilo rejects
deployments that violate that requirement at import/generation time.

## Requirements

### Requirement: Zone taxonomy

Celilo SHALL define a fixed set of network/security roles. The `NetworkZone`
type SHALL be exactly one of: `upstream`, `internal`, `dmz`, `app`, `secure`,
`secure-mgmt`, `external`, `control-plane-vpn`.

The normative list is the `NETWORK_ZONES` array in `apps/celilo/src/db/schema.ts`,
from which the `NetworkZone` type is derived. Any other enumeration — in code,
spec, or prose — is a copy and SHALL be treated as subordinate to that array.

- `upstream` — private transit between a downstream celilo firewall and an
  upstream router. It is classified and protected by firewall policy but is not
  a workload placement or IPAM target; its address authority is the upstream
  network.
- `internal` — a protected general-purpose network behind the firewall (NAT
  outbound, port-forward inbound), shielded from the uncontrolled `outside`
  internet. It MAY host the internal DNS resolver and/or celilo-mgmt, but is
  defined by its firewall posture, not by what it hosts.
- `dmz` — public-facing services within the home/lab perimeter (e.g. the caddy
  reverse proxy).
- `app` — internal application services not directly exposed to the internet,
  reachable by other internal services (e.g. the internal DNS resolver, monitoring).
- `secure` — the most restrictive segmented zone, for credentials and sensitive
  data (e.g. auth, databases).
- `secure-mgmt` — celilo's own control plane: the management server and
  management-plane modules. Both a placement zone and the control-plane tier — it
  sits outside the `dmz`→`app`→`secure` data-plane chain and reaches every
  data-plane tier by trust instead. Modules placed here inherit that reach, so
  placement in `secure-mgmt` is a privilege decision. celilo-mgmt MAY equally run
  in `internal`.
- `external` — cloud/VPS hosts outside the home/lab perimeter. Deployable only once
  an external (VPS) service is configured.
- `control-plane-vpn` — administrative remote-access clients. It is a classified
  network whose addresses are assigned by the VPN terminator, not a workload
  placement or IPAM target.

`upstream`, `external`, and `control-plane-vpn` are non-allocatable because their
address authority lies outside celilo IPAM. Only `external` is a workload
placement role among those three.

#### Scenario: External zone requires a VPS service

- **WHEN** a module is placed in the `external` zone
- **AND** no external/VPS service (e.g. Digital Ocean) is configured
- **THEN** celilo SHALL reject the deployment with guidance to add a service or
  machine for the external zone

### Requirement: Capability zone requirements

A well-known capability SHALL be able to declare a required zone. Celilo SHALL
enforce that a module providing that capability is placed in the required zone.

The Phase 0 well-known zone requirements are:

- `public_web` → `dmz`
- `dns_external` → `external`
- `dns_internal` → `app`
- `auth` → `secure`
- `database` → `secure`

#### Scenario: Zone requirement satisfied

- **WHEN** a module provides `dns_external` and is placed in the `external` zone
- **THEN** zone validation SHALL pass

#### Scenario: Zone requirement violated

- **WHEN** a module provides `dns_external` and is placed in the `dmz` zone
- **THEN** zone validation SHALL fail with an error naming the capability, the
  required zone, and the zone the module specified

### Requirement: Zone enforcement at import and generation

Celilo SHALL validate zone requirements during module import and during
generation, before any infrastructure is provisioned, so that a security
misconfiguration cannot reach deployment.

#### Scenario: Enforcement blocks a bad import

- **WHEN** a module is imported whose declared zone violates a required
  capability zone
- **THEN** celilo SHALL fail the import rather than proceed to generation

### Requirement: Zone roles are decoupled from literal addresses

A zone SHALL be identified by its role, never by a hardcoded subnet or address.
Concrete subnets are operator configuration and SHALL NOT be pinned to a zone
role in specs, tests, or generated defaults.

#### Scenario: Subnet is operator-supplied

- **WHEN** a zone is referenced in generation or policy
- **THEN** its concrete address range SHALL come from operator configuration, not
  from a literal baked into celilo
