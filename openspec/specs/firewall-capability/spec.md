# Firewall Capability

## Purpose

The `firewall` capability unifies every network-boundary device in a fleet — the
upstream ISP router that bridges `internal` to the `outside` internet, and the
segmenting firewall that bridges `internal` to `dmz`/`app`/`secure` — under one
provider-agnostic contract for exposing a service to the internet. A module that
needs to be reachable from outside makes a single `exposeService()` call; the
firewall chain handles the rest recursively, so no module hardcodes port-forward
or DNAT topology.

## Requirements

### Requirement: Zone-scoped capability provision

The `firewall` capability SHALL be zone-scoped: more than one module MAY provide
`firewall`, each for a different set of zones. The set of zones a module manages
is operator configuration, not a manifest constant — the manifest declares which
zones the module *can* manage; the operator configures which are active.

Capability registration SHALL persist a provider's managed zones (a set of zone
roles, or unset for a zone-agnostic capability).

#### Scenario: Two firewalls provide distinct zones

- **WHEN** an upstream-router module is configured to provide `firewall` for the
  `internal` zone and a segmenting-firewall module is configured to provide
  `firewall` for `dmz`, `app`, and `secure`
- **THEN** each provider SHALL be registered against exactly the zones it was
  configured for

### Requirement: Zone-scoped capability lookup

Capability lookup SHALL accept an optional zone argument. For a zone-scoped
capability, lookup SHALL return the provider whose managed zones include the
requested zone. For a zone-agnostic capability, lookup SHALL ignore the zone
argument. A `firewall` lookup without a zone SHALL error.

#### Scenario: Zone selects the right firewall

- **WHEN** `firewall` is looked up for the `dmz` zone
- **THEN** the segmenting-firewall provider that manages `dmz` SHALL be returned
- **AND** a lookup of `firewall` for the `internal` zone SHALL return the
  upstream-router provider

#### Scenario: Zone-agnostic lookup ignores zone

- **WHEN** a zone-agnostic capability (e.g. `dns_external`) is looked up
- **THEN** the zone argument SHALL have no effect on the resolved provider

### Requirement: Recursive expose protocol

Every `firewall` provider SHALL implement `exposeService()`. The operation SHALL
be recursive and delegate-upstream-first: a firewall with an `external` interface
SHALL create its rules and return; a firewall without one SHALL first look up the
`firewall` for its upstream zone and call `exposeService()` there, and SHALL
create its own local forwarding rules ONLY after the upstream call succeeds. The
result SHALL cascade back through the chain.

This ordering SHALL prevent orphaned rules — local DNAT is created only after the
upstream path is confirmed.

#### Scenario: DMZ service reaches the internet through the chain

- **WHEN** a `dmz` service calls `exposeService()` on its zone's firewall and that
  firewall has no `external` interface
- **THEN** the firewall SHALL call `exposeService()` on the `internal`-zone
  firewall first
- **AND** it SHALL create its local DNAT rule only after the upstream firewall
  reports success
- **AND** the externally reachable address SHALL be cascaded back to the caller

#### Scenario: Internal service exposed directly by the external-interface firewall

- **WHEN** a service on the `internal` zone calls `exposeService()` on the
  firewall that holds the `external` interface
- **THEN** that firewall SHALL create the port forward and return the external
  address directly, with no further delegation

### Requirement: Expose request and result contract

`exposeService()` SHALL accept the internal IP to expose, the ports (individual
values or ranges), an optional protocol (default TCP), and a human-readable
description. It SHALL return the public IP the service is reachable at and the NAT
IP on the firewall's own network.

The capability SHALL also provide `unexposeService()` to remove a previously
exposed service and `listExposedServices()` to enumerate services currently
exposed through a firewall.

#### Scenario: Exposed result carries the reachable address

- **WHEN** `exposeService()` completes successfully
- **THEN** it SHALL return the public `externalIp` at which the service is
  reachable, so the caller can register that address in DNS

### Requirement: Exposure requires a firewall for the zone

Zones exist wherever the infrastructure supports them; a module MAY deploy to a
zone that has no `firewall` provider. Port exposure SHALL fail at the
`exposeService()` step — not at deploy time — when no firewall exists for the
zone. Such a module SHALL be installed and running but not fully functional until
a firewall for its zone is deployed.

#### Scenario: Deploy to a zone without a firewall

- **WHEN** a module is deployed to the `dmz` zone before any `firewall` provider
  exists for `dmz`
- **THEN** the module SHALL install and run
- **AND** its exposure hook's `exposeService()` call SHALL fail, leaving the
  module installed-but-not-exposed
- **AND** re-deploying after a `firewall` for `dmz` exists SHALL let exposure
  succeed through the chain
