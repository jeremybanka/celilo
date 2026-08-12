## MODIFIED Requirements

### Requirement: Expose request and result contract

`exposeService()` SHALL accept the internal IP to expose, the ports (individual
values or ranges), an optional protocol (default TCP), and a human-readable
description. It SHALL return the public IP the service is reachable at and the NAT
IP on the firewall's own network.

The capability SHALL also provide `unexposeService()` to remove a previously
exposed service and `listExposedServices()` to enumerate services currently
exposed through a firewall.

The returned `externalIp` SHALL be an address the service is genuinely reachable at from the intended origin. It SHALL NEVER be a carrier-grade-NAT address (RFC 6598): such an address belongs to the carrier and is shared with other subscribers, so it is not what the internet sees when the fleet connects out. Returning it causes callers — the DNS registrar above all — to publish an address that is not the operator's, with no in-fleet check able to detect it.

A firewall whose only internet-facing interface holds a carrier-grade-NAT address SHALL report no external edge and delegate to an upstream firewall, which is celilo's existing behaviour for a firewall that does not own an edge. With no upstream to delegate to, the call SHALL fail, naming carrier-grade NAT and the observed address, rather than returning an address that will not work.

#### Scenario: Exposed result carries the reachable address

- **WHEN** `exposeService()` completes successfully
- **THEN** it SHALL return the public `externalIp` at which the service is
  reachable, so the caller can register that address in DNS

#### Scenario: Direct external edge

- **WHEN** the firewall holds exactly one publicly routable interface
- **THEN** `exposeService()` SHALL return that address as `externalIp`

#### Scenario: Carrier-grade NAT with an upstream firewall

- **WHEN** the firewall's only internet-facing interface holds an RFC 6598 address and an upstream firewall is available
- **THEN** the exposure SHALL be delegated upstream and the upstream's external IP returned
- **AND** the carrier-NAT address SHALL NOT be returned

#### Scenario: Carrier-grade NAT with no upstream firewall

- **WHEN** no upstream firewall is available
- **THEN** `exposeService()` SHALL fail, naming carrier-grade NAT and the observed address

#### Scenario: Upstream delegation

- **WHEN** the firewall has no external edge but an upstream firewall does
- **THEN** the exposure SHALL be delegated upstream and the upstream's external IP returned
