# Zone Lifecycle

## Purpose

Zones are network segments (subnet, gateway, VLAN) that exist as infrastructure
independent of any firewall. This capability defines how a zone comes into
existence, how services are placed into it, and how connectivity between zones —
and to the internet — is added later by a firewall module. The load-bearing
distinction: **a firewall does not create a zone; it connects zones.** Without a
firewall a zone is fully usable but isolated.

## Requirements

### Requirement: Zone network details live in system configuration

A zone's network details (subnet, gateway, VLAN) SHALL be stored as system
configuration, keyed by zone role (`network.<zone>.subnet` / `.gateway` /
`.vlan`). The segmented zones (`dmz` / `app` / `secure`) network details SHALL
be supplied through a firewall module's `zones` configuration and written to
system config on install so celilo can place modules and infer a system's zone;
the `internal` zone SHALL be the management network's own segment, not one of
the firewall-declared segments. Concrete subnets SHALL come from operator
configuration, never a literal pinned to a zone role.

#### Scenario: Segmented zone details recorded on firewall install

- **WHEN** a firewall module declaring `zones` for `dmz`/`app`/`secure` is deployed
- **THEN** each zone's subnet/gateway/VLAN SHALL be written to `network.<zone>.*` system config
- **AND** modules can subsequently be placed into those zones by role

### Requirement: A zone without a firewall is isolated but usable

A zone SHALL be usable in isolation: services can be deployed to it and run,
even when no firewall connects it to other zones or the internet. Cross-zone
traffic (receiving from another zone, sending to another zone, internet
exposure) SHALL require a firewall with an interface on that zone.

#### Scenario: Service runs in an unconnected zone

- **WHEN** a service is deployed to a zone that has no firewall
- **THEN** the service SHALL still deploy and run within that zone
- **AND** it SHALL NOT be reachable from other zones or the internet until a firewall connects the zone

### Requirement: Services deploy to any configured zone regardless of firewalls

Infrastructure placement (e.g. a Proxmox container service) SHALL be able to
deploy a system into any configured zone independent of whether a firewall
exists for that zone. Zone configuration and firewall connectivity SHALL be
separate concerns.

#### Scenario: Container placed before firewall exists

- **WHEN** an operator deploys a module into a configured zone that has no firewall yet
- **THEN** the container service SHALL create and provision the system in that zone
- **AND** the absence of a firewall SHALL NOT block placement

### Requirement: Firewall module registers connectivity per selected zone

A firewall module SHALL select which of the already-configured zones it has
interfaces on (a multi-select presented with each zone's subnet as a hint),
collect the firewall's IP on each selected zone, and register the `firewall`
capability scoped to exactly those zones. It SHALL NOT re-collect subnet,
gateway, or VLAN details, which already exist in system config.

#### Scenario: Firewall registers for its interface zones

- **WHEN** a firewall module is configured with interfaces on `dmz` and `app` and their per-zone IPs
- **THEN** it SHALL register the `firewall` capability for `dmz` and `app`
- **AND** it SHALL NOT prompt for those zones' subnet/gateway/VLAN

### Requirement: Zone-scoped firewall lookup selects the provider for a zone

Firewall is a zone-scoped capability: multiple firewall providers MAY exist,
each covering different zones. When a module in a given zone resolves the
`firewall` capability, the framework SHALL select the firewall provider that
covers that zone; where an upstream delegation chain exists, the providers SHALL
be composed so a forward can be delegated toward the external interface.

#### Scenario: Consumer in dmz resolves the dmz firewall

- **WHEN** a module in the `dmz` zone resolves the `firewall` capability
- **THEN** the framework SHALL return the firewall provider that has an interface on `dmz`

### Requirement: exposeService succeeds or fails with a clear reason

When a module calls `firewall.exposeService()`, the framework SHALL, if a
firewall covers the service's zone, create the NAT/forward rules and delegate
upstream as needed, returning the external and NAT ingress IPs. If no firewall
covers that zone it SHALL fail with a clear error naming the zone; if a firewall
covers the zone but has no upstream path to `external` it SHALL fail indicating
there is no path to the internet. In every failure case the service SHALL remain
deployed and running — only its external exposure is unavailable.

#### Scenario: Exposure with a firewall present

- **WHEN** a service in a zone with a covering firewall calls `exposeService()`
- **THEN** the firewall SHALL create the DNAT/forward rules (delegating upstream if required)
- **AND** return the external ingress IP and the NAT IP

#### Scenario: No firewall for the zone

- **WHEN** a service calls `exposeService()` in a zone no firewall covers
- **THEN** the call SHALL fail with an error naming the zone and directing the operator to deploy a firewall with an interface on it
- **AND** the service SHALL remain deployed and running

#### Scenario: Firewall present but no path to the internet

- **WHEN** a service calls `exposeService()` in a zone whose firewall has no upstream path to `external`
- **THEN** the call SHALL fail indicating the firewall can route within the zone but has no path to the internet
