# Internal DNS Zone Views

## Purpose

A caddy-fronted hostname must resolve to **different IPs depending on the
querying client's zone**: clients in the `internal` placement zone (the operator's
unmanaged LAN) can only reach caddy through the firewall's natIp DNAT, while
systems in the protected zones (`dmz`/`app`/`secure`, which route to caddy
directly with no NAT) need caddy's own zone IP. This capability teaches the
`dns_internal` providers source-based split-horizon "views" — one record, two
answers keyed on the querying client's source subnet — so the resolver, not each
consuming app, owns fronted-name resolution. Terminology here uses `internal` in
its **placement-zone** sense (the LAN behind a separate egress firewall);
"protected zones" means `{dmz, app, secure}` behind `fw-main`.

## Requirements

### Requirement: Source-based split-horizon views for fronted hostnames

For a caddy-fronted hostname the `dns_internal` provider SHALL answer differently
by the querying client's source zone: protected-zone clients (`dmz`/`app`/
`secure`) receive caddy's zone-routable (dmz) IP, and `internal`-zone clients
receive the firewall natIp. The mapping from client to view SHALL be keyed on the
client's zone subnet.

#### Scenario: Protected client vs internal client

- **WHEN** a `dmz`- or `app`-zone system resolves a caddy-fronted hostname
- **THEN** it SHALL receive caddy's dmz IP (routed directly, no NAT)
- **AND** WHEN an `internal`-zone LAN device resolves the same hostname it SHALL
  receive the firewall natIp (reached via the DNAT)

### Requirement: The resolver runs in a protected zone

The `dns_internal` provider SHALL be placed in a protected zone (`dmz`, alongside
caddy), because `fw-main` routes protected↔protected without NAT but NATs
protected↔`internal`. A resolver in the `internal` zone would see every
protected-zone query as `fw-main`'s address and could not distinguish `dmz` from
`app` from `secure`; a resolver in a protected zone sees each protected client's
real source IP, while only `internal` queries arrive NAT'd — which is exactly the
one zone that must receive the natIp.

#### Scenario: Protected sources are distinguishable

- **WHEN** the resolver is placed in `dmz`
- **THEN** it SHALL observe the real source IP of each protected-zone client
- **AND** answer each client the view for its own zone

### Requirement: A dedicated source-preserving DNS ingress for internal clients

Because `internal`-zone devices cannot route into the segmented zones, the
firewall SHALL provide a dedicated DNS-ingress IP on the `internal` network,
DNAT'd to the resolver's dmz IP on port 53, distinct from caddy's natIp so the
resolver's reachability is independent of caddy's lifecycle. The DNAT SHALL
preserve the client source address, so an `internal` query arrives as its own LAN
address, matches no protected view, and receives the natIp default. This ingress
IP is only the transport to reach the resolver; it is not itself an answer.

#### Scenario: Internal query reaches the resolver and gets the natIp

- **WHEN** an `internal`-zone device queries the DNS-ingress IP for a fronted
  hostname
- **THEN** the query SHALL arrive at the resolver with its real LAN source
  address
- **AND** match no protected view, so the resolver returns the natIp

### Requirement: dns-client-config aspect targets the resolver per zone

The `dns-client-config` base-module aspect SHALL point each system's
`/etc/resolv.conf` at the resolver according to the system's zone: protected-zone
systems at the resolver's dmz IP (queried directly), and `internal`-zone systems
at the DNS-ingress IP (via the firewall DNAT).

#### Scenario: Aspect branches on target zone

- **WHEN** the aspect configures a protected-zone system
- **THEN** its `/etc/resolv.conf` SHALL name the resolver's dmz IP
- **AND** WHEN it configures an `internal`-zone system it SHALL name the
  DNS-ingress IP

### Requirement: Record contract carries a zone-routable value

`DnsRecordRequest` SHALL carry an optional `zoneRoutableValue` in addition to the
LAN/default `value`. `value` remains the natIp (the default answer); when
`zoneRoutableValue` is set, the provider SHALL materialize per-zone view overrides
answering that value to all protected zones, in addition to the natIp default.
`zoneRoutableValue` is orthogonal to `zone?`: `zone?` selects which authoritative
domain the record lands in, whereas `zoneRoutableValue` selects a second answer
for a different audience (in-zone clients) for the same record.

#### Scenario: caddy passes both values

- **WHEN** caddy registers a fronted hostname with `value: natIp` and
  `zoneRoutableValue: <caddy dmz IP>`
- **THEN** the provider SHALL write the natIp as the default answer
- **AND** materialize protected-zone view overrides answering caddy's dmz IP

### Requirement: View overrides are persistent, wholesale-reconciled config

Per-zone view overrides SHALL be written as persistent resolver configuration
(not ephemeral runtime control state), rendered wholesale from the full record
ledger and applied atomically (validated before activation, backed up on failure,
then reloaded). A single ledger-driven reconcile SHALL be the only writer, invoked
after any fronted register/delete and re-run by the deploy-time backfill, so the
live path and backfill converge on the same config. The overrides SHALL survive
both reboot and resolver redeploy.

#### Scenario: Views survive a reboot

- **WHEN** the resolver host reboots after view overrides are reconciled
- **THEN** the per-zone overrides SHALL still be in effect, because they are
  persistent config rather than runtime state

### Requirement: Zone subnets come from operator config, never hardcoded

The resolver's per-zone view mapping SHALL be templated from the operator-supplied
`network.<zone>.subnet` values exposed to the provider module. Roles SHALL NOT
hardcode any subnet literal for a zone role.

#### Scenario: Subnet is operator-supplied

- **WHEN** the resolver renders its client-to-view mapping
- **THEN** each zone's subnet SHALL come from operator configuration, not a literal
  baked into the module

### Requirement: The resolver owns fronted-name resolution, not consumer pins

Fronted-name resolution SHALL be owned by the `dns_internal` capability. Consumer
modules SHALL NOT inject `/etc/hosts` pins to reach a fronted hostname; the
per-consumer pin approach and the `host_pins:` framework generalization are
superseded by source-based views. (The pin was also fragile: a cloud-init VM
regenerates `/etc/hosts` on every boot, wiping the pin.)

#### Scenario: A protected consumer needs no pin

- **WHEN** a protected-zone consumer (e.g. forgejo in `app`) resolves a fronted
  hostname such as `auth.<domain>`
- **THEN** it SHALL receive caddy's dmz IP from the resolver
- **AND** require no `/etc/hosts` pin, surviving a reboot correctly

### Requirement: Both providers must reach view parity before pins are removed

Both `dns_internal` providers (`knot-unbound-internal` and `technitium`) SHALL
implement source-based views before the consumer pins are removed, so a fleet on
either provider does not regress. Pins SHALL be removed only after the protected
path is proven end-to-end.

#### Scenario: Parity gates pin removal

- **WHEN** only one provider implements views
- **THEN** the consumer `/etc/hosts` pins SHALL NOT be removed until both
  providers answer fronted names correctly per zone

### Requirement: External-zone systems get no view

Systems in the `external` zone (cloud/VPS) reach services via public DNS, not the
internal resolver, and SHALL NOT receive a source-based view.

#### Scenario: External zone out of scope

- **WHEN** an `external`-zone system resolves a fronted hostname
- **THEN** it SHALL use public DNS and receive no internal view override
