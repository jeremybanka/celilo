## MODIFIED Requirements

### Requirement: Service-name records resolve to the reachable ingress

Internal split-horizon DNS records for user-facing **service names** (e.g.
`www.<domain>`, `auth.<domain>`) SHALL resolve to the firewall's `natIp` (its LAN-side
DNAT ingress), NOT to the provider's zone-side container IP, so that systems in the
`internal` placement zone can reach the service through the firewall's DNAT.

Container **hostname** records (inter-service identity) SHALL continue to resolve to the
provider's zone-side container IP. External DNS SHALL continue to resolve to the
firewall's external IP.

#### Scenario: Service name resolved from the internal zone

- **WHEN** a system in the `internal` zone resolves a service name (e.g. `www.<domain>`)
- **THEN** the internal resolver SHALL return the firewall's `natIp`
- **AND** a connection to that `natIp` SHALL be DNAT-forwarded to the provider container

#### Scenario: Hostname record unchanged

- **WHEN** an inter-service hostname record (e.g. `caddy.<internal-domain>`) is resolved
- **THEN** the internal resolver SHALL return the provider's zone-side container IP

#### Scenario: Service deployed directly in the internal zone

- **WHEN** a service is deployed in the `internal` zone with no intervening firewall hop
- **THEN** its `natIp` SHALL equal its own container IP, so the service-name record
  resolves directly to the container
