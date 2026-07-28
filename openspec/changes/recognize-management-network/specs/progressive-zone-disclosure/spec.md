## MODIFIED Requirements

### Requirement: Management install discovers internal zone and DNS

The management module's install hook — which runs against the management box
itself — SHALL discover and write, logging exactly what it discovered:

- the CIDR of the interface carrying the default route, recorded as the zone the
  box actually occupies: `network.internal.subnet` when nothing is configured yet
  (the single-network case, where the box sits on the internal LAN), or
  `network.secure-mgmt.subnet` when `internal` is already configured and the box
  is NOT on it (the segmented case, where the box has its own control-plane
  network),
- the default route's gateway, recorded as the matching `.gateway` for whichever
  zone was chosen (`internal` is treated as untagged, with no VLAN),
- `dns.primary` from the box's first resolver in `/etc/resolv.conf`,
- `dns.fallback` from the second resolver if present, else a public fallback.

Discovery SHALL remain a first-install fallback and SHALL NOT overwrite an
already-configured subnet in either zone. The discovered network SHALL NOT be
discarded merely because it is not the internal LAN — celilo needs to know its own
network for firewall trust and split-horizon DNS.

Because the management module is the first module deployed, this SHALL satisfy the
requirement that DNS be configured before any subsequent deploy.

#### Scenario: Internal zone and DNS seeded from the host at install

- **WHEN** the management module is installed and no zone addressing is configured
- **THEN** it SHALL write `network.internal.{subnet,gateway}` from the host's
  primary interface and default route
- **AND** it SHALL write `dns.primary`/`dns.fallback` from the host's resolver
  configuration
- **AND** it SHALL log the discovered values so the operator can see them

#### Scenario: Management box lives off the internal network

- **WHEN** `network.internal.subnet` is already configured
- **AND** the management box's own network is not that subnet
- **THEN** it SHALL record the discovered network as `network.secure-mgmt.{subnet,gateway}`
- **AND** it SHALL NOT modify the configured `internal` values

#### Scenario: Discovery never clobbers a configured value

- **WHEN** the zone the discovered network would be recorded under is already set
- **THEN** it SHALL write nothing for that zone
