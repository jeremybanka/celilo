# Progressive Zone Disclosure

## Purpose

Network topology (subnets, gateways, VLANs) is a *network* concern, not a
management-server concern. A freshly installed management server knows only the
`internal` placement zone it is physically sitting on; the `dmz`, `app`, and
`secure` zones come into being only as the operator deploys the firewall module
that provides them. This keeps addressing owned by the modules that actually
supply each network, and lets the management server deploy non-interactively
because it no longer owns network questions.

## Requirements

### Requirement: Deployable zones are those with a configured subnet

The set of deployable placement zones SHALL equal the set of
`network.<zone>.subnet` rows present in system config. A deploy targeting a zone
with no such row SHALL fail with "zone not configured". No zone-gating code beyond
IPAM's existing absent-row-throws behavior SHALL be required.

#### Scenario: Deploy to an unconfigured zone fails

- **WHEN** a module is deployed to the `dmz` zone and no `network.dmz.subnet` row
  exists in system config
- **THEN** IPAM allocation SHALL fail with "zone not configured"

#### Scenario: Deploy to a configured zone allocates

- **WHEN** a module is deployed to the `internal` zone whose subnet row is present
- **THEN** IPAM SHALL allocate an address from that subnet

### Requirement: Network and DNS addressing carry no defaults

System-config schema SHALL NOT provide default values for the `subnet`,
`gateway`, or `vlan` of the `dmz`, `app`, or `secure` zones, nor for the
`internal` zone's subnet/gateway, nor for `dns.primary`/`dns.fallback`. These keys
remain valid for validation but SHALL emit no default, so `system init` seeds none
of them. The `network.bridge` key (a container-service concept, e.g. `vmbr0`)
SHALL keep its default.

#### Scenario: Freshly initialized box has no zone addressing

- **WHEN** a box is initialized with `system init`
- **THEN** system config SHALL contain no `network.<zone>` zone-addressing rows
  and no `dns.*` rows
- **AND** `network.bridge` SHALL still be present

### Requirement: Management install discovers internal zone and DNS

The management module's install hook — which runs against the management box
itself — SHALL discover and write, logging exactly what it discovered:

- `network.internal.subnet` from the CIDR of the interface carrying the default
  route,
- `network.internal.gateway` from the default route's gateway (`internal` is
  treated as untagged, with no VLAN),
- `dns.primary` from the box's first resolver in `/etc/resolv.conf`,
- `dns.fallback` from the second resolver if present, else a public fallback.

Because the management module is the first module deployed, this SHALL satisfy the
requirement that DNS be configured before any subsequent deploy.

#### Scenario: Internal zone and DNS seeded from the host at install

- **WHEN** the management module is installed
- **THEN** it SHALL write `network.internal.{subnet,gateway}` from the host's
  primary interface and default route
- **AND** it SHALL write `dns.primary`/`dns.fallback` from the host's resolver
  configuration
- **AND** it SHALL log the discovered values so the operator can see them

### Requirement: Celilo owns the fleet SSH key

Celilo — not a module variable and not an interview answer — SHALL own an ed25519
keypair used to reach managed machines and provision containers. During management
install, celilo SHALL generate this keypair if absent, record its public key as
`ssh.public_key` in system config, and log the public key with guidance to add it
to the machines celilo will manage. Deploy/provision machinery SHALL read
`ssh.public_key` from system config.

#### Scenario: SSH key generated and recorded at install

- **WHEN** the management module is installed and no fleet keypair exists
- **THEN** celilo SHALL generate an ed25519 keypair, record its public key as
  `ssh.public_key`, and print that public key for the operator

### Requirement: Management module owns no network, DNS, or SSH-key variables

The management module SHALL NOT declare network subnet/gateway variables, DNS
variables, or an SSH-public-key variable. With those removed, every remaining
management-module variable SHALL have a default, yielding an empty config
interview and a non-interactive deploy.

#### Scenario: Management deploys with no interview

- **WHEN** the management module is deployed with no TTY and no interview responder
- **THEN** the deploy SHALL emit no required-config interview questions and
  SHALL complete

### Requirement: The firewall module provides additional zone networks

A firewall-capable module SHALL be the source of the `dmz`, `app`, and `secure`
zone networks. When deployed, for each additional network it bridges, the operator
designates a zone and supplies its addressing, and the module SHALL write
`network.<zone>.{subnet,gateway,vlan}` into system config. IPAM SHALL then be able
to allocate in those newly disclosed zones.

#### Scenario: Deploying the firewall unlocks its zones

- **WHEN** the firewall module is deployed providing a `dmz` network with its
  addressing
- **THEN** `network.dmz.subnet` SHALL appear in system config
- **AND** a subsequent container deploy to `dmz` SHALL allocate from it

### Requirement: Internal-DNS provider repoints primary DNS

When a module providing the `dns_internal` capability is deployed, `dns.primary`
SHALL be repointed at that system so the fleet resolves internal names through it,
and the resolver discovered at management install SHALL become the fallback /
resolver-of-last-resort.

#### Scenario: dns_internal provider takes over primary resolution

- **WHEN** a `dns_internal` provider is deployed
- **THEN** `dns.primary` SHALL point at that provider's system
- **AND** the previously discovered upstream resolver SHALL be demoted to fallback
