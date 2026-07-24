# DNS Registrar

## Purpose

The `dns_registrar` capability lets a module publish and maintain **public**
DNS records (Dynamic-DNS A records) at a domain registrar without knowing which
registrar is in use. A provider module (e.g. `namecheap`) implements the
capability against a specific registrar's DDNS API; consumer modules (caddy,
internal DNS, auth, etc.) call it through `context.capabilities.dns_registrar`
to point a hostname at an IP, and the framework keeps a ledger of what it asked
DNS to serve so it can be re-asserted over time.

## Requirements

### Requirement: registerHost publishes a public A record

The `dns_registrar` capability SHALL expose `registerHost(request)`, where
`request` is `{ fqdn: string; ip?: string }`. Calling it SHALL register or
update the public A record for `fqdn`, returning the provider's `HookResult`.
Consumers SHALL obtain the capability via `context.capabilities.dns_registrar`
and SHALL NOT pass the parent domain explicitly.

#### Scenario: Consumer registers a hostname

- **WHEN** a consumer module calls `registerHost({ fqdn: "www.example.net", ip: "<external-ip>" })`
- **THEN** the provider SHALL set the public A record for `www.example.net` to that IP
- **AND** the call SHALL return a `HookResult`

### Requirement: Domain resolved by longest-suffix match

The capability SHALL resolve the parent domain for an `fqdn` by longest-suffix
match against the provider's managed `domains`. The portion of the FQDN to the
left of the matched domain SHALL become the host label sent to the DDNS API; an
FQDN equal to a managed domain SHALL use the apex label `@`. Callers SHALL NOT
pass the domain.

#### Scenario: Subdomain and apex resolution

- **WHEN** the provider manages `["example.net", "celilo.computer"]`
- **AND** a consumer registers `static.celilo.computer`
- **THEN** the request SHALL target domain `celilo.computer` with host label `static`
- **AND** registering `example.net` SHALL target domain `example.net` with host label `@`

#### Scenario: Unmanaged FQDN triggers the ensure interview

- **WHEN** a consumer registers an FQDN that matches none of the provider's managed domains
- **THEN** the capability SHALL throw a `MissingProviderInputError(<registrar>, "managed_domain", <fqdn>)`
- **AND** this SHALL trigger the cross-module ensure interview to add the domain rather than silently succeed

### Requirement: IP is optional with source-IP auto-detection

The `ip` field of the request SHALL be optional. When omitted, the underlying
provider SHALL use the source IP of the DDNS request (Namecheap-style
auto-detection) as the record value.

#### Scenario: Omitted IP auto-detects

- **WHEN** a consumer calls `registerHost({ fqdn: "www.example.net" })` with no `ip`
- **THEN** the record value SHALL be the source IP observed by the provider's DDNS endpoint

### Requirement: Registrations modify PUBLIC DNS with the externally-reachable IP

The capability SHALL update what the public internet resolves for the FQDN. The
IP registered SHALL be the externally-reachable ingress address (e.g. the
firewall's external IP returned from `firewall.exposeService`), never an
internal / RFC-1918 target IP. Publishing an internal address as a public
record SHALL be treated as a defect.

#### Scenario: Public record points at the ingress IP

- **WHEN** a consumer exposes a service and then registers its hostname
- **THEN** the value passed as `ip` SHALL be the firewall's external ingress IP, not the service's internal container IP

### Requirement: Registrar is decoupled from consumers

Consumer modules SHALL depend on the `dns_registrar` capability, never on a
specific registrar implementation. Any provider module implementing the
capability contract (Namecheap today, other registrars in future) SHALL satisfy
a consumer's `requires.capabilities: [{ name: dns_registrar }]` without changes
to the consumer.

#### Scenario: Consumer works against any provider

- **WHEN** a consumer requires `dns_registrar` and any conforming provider is deployed
- **THEN** the consumer SHALL resolve and call the capability without referencing the provider's identity

### Requirement: dns_registrar is zone-agnostic

The `dns_registrar` capability SHALL be zone-agnostic: it deploys no
infrastructure and only makes API calls, so it SHALL NOT be zone-enforced
(`zone_enforced: false`). A provider MAY declare a canonical hostname but SHALL
NOT require placement in a specific zone.

#### Scenario: No zone enforcement on the provider

- **WHEN** a module providing `dns_registrar` is imported
- **THEN** zone validation SHALL NOT reject it based on a required zone for the capability

### Requirement: Provider declares its managed domains

A provider SHALL declare the set of domains it manages, exposed through the
capability data as a `domains` array. The capability contract SHALL NOT carry an
implicit "primary domain" convenience field; a consumer that needs to commit to
a specific domain SHALL declare its own explicit user-set `domain` variable
rather than inheriting the household's first registered domain.

#### Scenario: Consumer chooses a domain explicitly

- **WHEN** a consumer needs a concrete domain to build an FQDN
- **THEN** it SHALL read the provider's `domains` list or declare its own `domain` variable
- **AND** it SHALL NOT receive an implicit primary domain from the capability

### Requirement: Successful registrations are recorded in a ledger

The framework SHALL record every successful `registerHost` call in the
`dns_registrations` ledger, capturing FQDN, IP (or `auto` when source-detected),
the provider module, the consumer module, and the registered/refreshed
timestamps. Failed calls and `MissingProviderInputError` outcomes SHALL NOT be
recorded. The ledger SHALL be viewable read-only via `celilo dns registrations`,
showing module names (never UUIDs).

#### Scenario: Ledger records a registration

- **WHEN** a consumer's `registerHost` call succeeds
- **THEN** a ledger row SHALL be written with the provider name, consumer name, FQDN, IP (or `auto`), and timestamps
- **AND** `celilo dns registrations` SHALL list that row using module names

#### Scenario: Failed registration is not recorded

- **WHEN** a `registerHost` call throws (including `MissingProviderInputError`)
- **THEN** no ledger row SHALL be written for that call

### Requirement: Providers refresh registrations on a timer

Every `dns_registrar` provider SHALL implement a `refresh_registrations` hook
and subscribe it to a `timer.tick.*` event. The framework SHALL inject the
provider's ledger rows as the hook's `registrations` input (module scripts SHALL
NOT read the celilo DB directly). The hook SHALL re-assert each registration
against the underlying DNS API and SHALL fail loudly if any registration cannot
be re-asserted. On success, the framework SHALL stamp those rows as refreshed.

#### Scenario: Periodic refresh re-asserts every record

- **WHEN** a subscribed `timer.tick.*` event fires
- **THEN** the framework SHALL invoke `refresh_registrations` with the provider's ledger rows
- **AND** the hook SHALL re-send each registration to the DNS API
- **AND** on success the affected ledger rows SHALL have their refreshed timestamp updated

#### Scenario: A record that cannot be re-asserted fails loudly

- **WHEN** any registration in the batch cannot be re-asserted to the DNS API
- **THEN** the `refresh_registrations` hook SHALL fail rather than silently skip it
