## MODIFIED Requirements

### Requirement: Zone taxonomy

Celilo SHALL define a fixed set of placement/security zones. The `NetworkZone`
type SHALL be exactly one of: `internal`, `dmz`, `app`, `secure`, `secure-mgmt`,
`external`.

- `internal` — a semi-trusted network behind the firewall (NAT outbound,
  port-forward inbound), shielded from the uncontrolled `outside` internet. It MAY
  host the internal DNS resolver and/or celilo-mgmt, but is defined by its firewall
  posture, not by what it hosts.
- `dmz` — public-facing services within the home/lab perimeter (e.g. the caddy
  reverse proxy).
- `app` — internal application services not directly exposed to the internet,
  reachable by other internal services (e.g. the internal DNS resolver, monitoring).
- `secure` — the most restrictive segmented zone, for credentials and sensitive
  data (e.g. auth, databases).
- `secure-mgmt` — the management plane: where celilo's own management server and
  management-plane modules run. A placement zone and the CONTROL-plane tier — it is
  absent from the `dmz→app→secure` data-plane adjacency chain, reaching every
  data-plane tier by trust instead. Modules placed here inherit that reach, so
  placement is a privilege decision. `celilo-mgmt` may also run in `internal`.
- `external` — cloud/VPS hosts outside the home/lab perimeter. Deployable only once
  an external (VPS) service is configured.

#### Scenario: External zone requires a VPS service

- **WHEN** a module is placed in the `external` zone
- **AND** no external/VPS service (e.g. Digital Ocean) is configured
- **THEN** celilo SHALL reject the deployment with guidance to add a service or
  machine for the external zone

#### Scenario: Management-plane module placement

- **WHEN** a module declares `requires.system.zone: secure-mgmt`
- **THEN** celilo SHALL place it in the management zone like any other placement zone

#### Scenario: Management zone is not a data-plane tier

- **WHEN** the firewall renders the segmented tier adjacency chain
- **THEN** `secure-mgmt` SHALL NOT appear as a tier in that chain
