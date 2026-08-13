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

A firewall holding a carrier-grade-NAT interface SHALL refuse to converge (see `firewall-interface-classification`), so `exposeService` never runs against one. celilo SHALL NOT delegate upstream on a carrier address: it does not know what such an interface is for, and proceeding would be a guess. **Amended 2026-08-13** — an earlier version of this requirement had the exposure delegate upstream instead.

#### Scenario: Exposed result carries the reachable address

- **WHEN** `exposeService()` completes successfully
- **THEN** it SHALL return the public `externalIp` at which the service is
  reachable, so the caller can register that address in DNS

#### Scenario: Direct external edge

- **WHEN** the firewall holds exactly one publicly routable interface
- **THEN** `exposeService()` SHALL return that address as `externalIp`

#### Scenario: Carrier-grade NAT on the firewall

- **WHEN** any interface on the firewall holds an RFC 6598 address
- **THEN** the converge SHALL refuse before any exposure is attempted
- **AND** no carrier-NAT address SHALL ever be returned as `externalIp`

#### Scenario: Upstream delegation

- **WHEN** the firewall has no external edge but an upstream firewall does
- **THEN** the exposure SHALL be delegated upstream and the upstream's external IP returned
