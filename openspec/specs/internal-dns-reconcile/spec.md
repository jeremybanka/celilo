# Internal DNS Reconcile

## Purpose

When a module publishes a hostname under a domain the internal resolver was not
already configured for, and when the resolver is (re)deployed after modules have
already published, the internal split-horizon face must converge to the full
desired record set from celilo's durable state. This capability defines
on-demand zone auto-creation and deploy-time reconciliation (backfill) of
published web-route records, both flowing through one code path so live writes
and backfill cannot diverge. Here "internal" means the split-horizon DNS *view*
served by `dns_internal`, not the `internal` placement zone.
## Requirements
### Requirement: Auto-create the zone on demand

When a live `registerRecord` targets a host whose registrable domain is not among
the resolver's currently-served zones, the provider SHALL create that Primary
zone on demand and proceed, rather than rejecting the record. Zone creation SHALL
be idempotent (tolerate "already exists") and add the new zone to the in-memory
zone set so subsequent records in the same call path resolve. This is safe
because internal split-horizon zones are for celilo-owned domains, where making
the resolver authoritative introduces no unknown-host NXDOMAIN risk.

#### Scenario: Publishing under a not-yet-served domain

- **WHEN** `registerRecord` is called for `apt.celilo.computer` while the resolver
  serves only `example.net`
- **THEN** the provider SHALL create the `celilo.computer` Primary zone
- **AND** register the record in it, instead of rejecting with "no internal zone
  matches host"

### Requirement: Reconcile published web-route records at provider deploy

On every `dns_internal` provider deploy, celilo SHALL reconcile the internal face
against durable state by replaying the desired record set through the provider's
own `registerRecord`. This SHALL include a backfill over the distinct published
web-route hostnames (from celilo's durable `web_routes`), registering each
hostname's record once. Because backfill and live writes use the same capability
path, they cannot diverge.

#### Scenario: Provider redeploy re-establishes published records

- **WHEN** a module published a web route before the resolver existed (or before a
  redeploy)
- **AND** the `dns_internal` provider is deployed
- **THEN** the provider SHALL re-register that web route's record from durable
  state, without the publishing module re-running

### Requirement: Zone derivation uses the registrable domain

The target zone for a published hostname SHALL be computed from the host's
registrable domain (eTLD+1) via a `registrableDomain(host)` helper exported from
`@celilo/capabilities`, so both provider modules share one implementation without
a cross-module import.

#### Scenario: Registrable domain drives the zone

- **WHEN** `registrableDomain("apt.celilo.computer")` is evaluated
- **THEN** it SHALL yield `celilo.computer` as the zone to ensure and register in

### Requirement: Already-FQDN web-route hosts bypass per-zone concatenation

Published web-route FQDNs SHALL be registered on the direct `registerRecord` path
and SHALL NOT be routed through the per-system `on_system_event` handler, because
that handler concatenates `<hostname>.<zone>` per managed zone and would corrupt
an already-fully-qualified host (e.g. `apt.celilo.computer` →
`apt.celilo.computer.example.net`).

#### Scenario: FQDN web route is registered verbatim

- **WHEN** a web route with an already-qualified hostname is reconciled
- **THEN** it SHALL be registered at that exact FQDN
- **AND** SHALL NOT be suffixed with each managed zone's domain

### Requirement: Published-route record value is the firewall natIp

A published web-route hostname's internal record value SHALL be the firewall's
LAN-side natIp (the DNAT ingress), because the internal resolver's real consumer
for these names is the operator's unmanaged LAN devices, which reach the fronted
service only through the firewall's DNAT and have no route into the segmented
zones. (Source-based per-zone answers for managed-zone clients are the concern of
the internal-dns-zone-views capability, which supersedes the earlier per-consumer
`/etc/hosts` pin approach.)

#### Scenario: LAN device resolves a fronted hostname to the natIp

- **WHEN** an unmanaged LAN device resolves a caddy-fronted hostname via the
  internal resolver
- **THEN** it SHALL receive the firewall's natIp
- **AND** connect to the fronted service through the firewall's DNAT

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

