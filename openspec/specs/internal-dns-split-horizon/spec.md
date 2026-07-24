# Internal DNS Split-Horizon Domains

## Purpose

Every domain the home lab manages gets two independent faces: an **external**
face (public A records via the `dns_registrar` capability) and an **internal**
face (a split-horizon DNS *view* served by the `dns_internal` capability inside
the network). This capability defines how the internal resolver learns the
managed-domain set, creates a split-horizon zone per domain, resolves records
across those zones, and auto-registers every celilo-deployed system. Here
"internal" means the split-horizon DNS *view* sense (the internal DNS answer for
a domain), not the `internal` placement zone.

## Requirements

### Requirement: External/internal domain duality

Every managed domain SHALL have both an external face (`dns_registrar`, public
A records resolvable from the internet) and an internal face (`dns_internal`, a
split-horizon zone resolvable only inside the network). There SHALL be one set
of managed domains; each provider renders its own face of that set. The
`dns_internal` capability MAY be provided by more than one module (e.g.
`technitium`, `knot-unbound-internal`); every provider MUST implement the same
multi-zone behavior.

#### Scenario: A managed domain has both faces

- **WHEN** a domain is added to the registrar's managed set
- **THEN** the registrar publishes its public A records (external face)
- **AND** the internal resolver serves a split-horizon zone for it (internal
  face), returning LAN-side answers to internal clients while the world gets the
  firewall's external IP

### Requirement: Internal resolver learns the domain set from the registrar

The `dns_internal` provider SHALL learn the managed-domain set from
`$capability:dns_registrar.domain_list` rather than a separately configured
domain, so the internal and external faces cannot drift. The provider SHALL NOT
require the operator to maintain a second hand-written domain list.

#### Scenario: A newly-added registrar domain reaches the resolver

- **WHEN** the registrar gains a new managed domain
- **AND** a `dns_internal` provider next deploys or reconciles
- **THEN** the provider SHALL observe the new domain and create its
  split-horizon zone, with no intervening registrar re-registration step

### Requirement: domain_list is a computed, never-stale, secret-safe value

`dns_registrar.domain_list` SHALL be a computed value derived on access from the
keys of the registrar's `ddns_passwords` secret map, never persisted as a stored
row. Because it is recomputed on every access it cannot go stale. It SHALL expose
only the non-sensitive projection — the domain names (the map keys) — and MUST
NOT surface the password values.

#### Scenario: domain_list surfaces domains, never passwords

- **WHEN** `$capability:dns_registrar.domain_list` is resolved
- **THEN** it SHALL evaluate to the current set of managed domain names
- **AND** it SHALL NOT expose any `ddns_passwords` secret value

### Requirement: One split-horizon zone per managed domain

Each `dns_internal` provider SHALL create one Primary split-horizon zone for
each domain in the resolver's domain set. Zone creation SHALL be idempotent
create-if-missing (an already-existing zone is treated as success), so
re-running converges and a newly-added domain simply adds its zone.

#### Scenario: Re-deploy converges zones

- **WHEN** a `dns_internal` provider deploys with domains it already has zones for
  plus one new domain
- **THEN** existing zones SHALL be left intact
- **AND** exactly the missing zone SHALL be created

### Requirement: Zone derivation by longest-suffix match

When `registerRecord({host, zone?, …})` is called without a `zone`, the provider
SHALL derive the target zone by longest registered-zone-suffix match on `host`
(e.g. `www.celilo.computer` → zone `celilo.computer`). If no registered zone
matches the host, the provider SHALL fail with a clear error rather than attempt
a wrong-zone write.

#### Scenario: Missing zone is derived from the host

- **WHEN** `registerRecord` is called for `www.celilo.computer` with no `zone`
- **AND** `celilo.computer` is a managed zone
- **THEN** the record SHALL be created in the `celilo.computer` zone

#### Scenario: No matching zone errors loudly

- **WHEN** `registerRecord` is called for a host whose suffix matches no managed
  zone
- **THEN** the provider SHALL return a clear "no zone matches" error

### Requirement: Managed hosts register in every managed zone

There SHALL be no "primary internal zone" concept. A celilo-managed host SHALL
register its internal A record in **every** managed split-horizon zone, so the
host is reachable under whichever managed domain a client uses (e.g. a host
resolves as both `<host>.example.net` and `<host>.celilo.computer`). The internal
resolver's own self-record SHALL likewise land in every zone.

#### Scenario: A host is reachable under every managed domain

- **WHEN** a managed host registers its internal A record
- **AND** two domains are managed
- **THEN** the host SHALL resolve internally under both domains

### Requirement: Internal zones forward on miss

Internal split-horizon zones SHALL be authoritative **and** forward-on-miss: a
name explicitly registered resolves to its LAN-side answer (split-horizon),
while a name not registered in the zone SHALL fall through to the upstream/public
resolver rather than returning NXDOMAIN. This makes any gap in auto-registration
harmless — an unregistered internal name resolves to its public answer instead of
breaking.

#### Scenario: Unregistered name falls through to public

- **WHEN** an internal client queries a name in a managed zone that has no
  explicit internal record
- **THEN** the resolver SHALL return the upstream/public answer, not NXDOMAIN

### Requirement: Auto-register deployed systems via the event bus

Every celilo-deployed system SHALL automatically get an internal A record, wired
through the celilo event bus rather than a direct deploy-pipeline call. The
deploy/teardown path SHALL emit `system.created` and `system.destroyed` events
(payload carrying at least `{ hostname, target_ip }`) when a system — a machine
or container-service instance hosting a deployment — comes up or is torn down.
Each `dns_internal` provider SHALL declare a manifest subscription to these
events; on `system.created` it registers the host's A record into every managed
zone, and on `system.destroyed` it deregisters those records.

#### Scenario: System create registers, destroy deregisters

- **WHEN** a system emits `system.created`
- **THEN** the subscribed `dns_internal` provider SHALL register the host's A
  record in every managed zone
- **AND** on the system's later `system.destroyed` the same records SHALL be
  deregistered

#### Scenario: No provider means no failure

- **WHEN** `system.created` is emitted and no `dns_internal` provider is
  subscribed
- **THEN** the event SHALL be emitted and left unconsumed
- **AND** the deploy SHALL NOT block or fail

### Requirement: A late provider backfills existing systems

Event deliveries are bound at emit time — subscribers are matched when the event
is emitted, and an event is never retroactively delivered to a subscriber that
registers later. Therefore, when a `dns_internal` provider is deployed, it SHALL
backfill A records for every already-deployed system (re-driving each existing
host through registration), rather than relying on replaying past events.

#### Scenario: Provider deployed after other systems

- **WHEN** several systems were deployed before any `dns_internal` provider
  existed
- **AND** a `dns_internal` provider is then deployed
- **THEN** the provider SHALL register A records for all pre-existing systems

### Requirement: DNS mechanics live in the module, orchestration in celilo

celilo SHALL own only what no single module can know — which module provides
`dns_internal`, and the host inventory used for backfill. A thin celilo bridge
SHALL read a `system.*` event (or enumerate existing hosts for backfill), find
the provider, and invoke the provider's own `on_system_event` hook. Each provider
SHALL own the DNS mechanics: given `{ hostname, targetIp, op }` as injected
inputs, its `on_system_event` hook uses its **own** injected `registerRecord` /
`deleteRecord` across its own zone set. The hook SHALL NOT enumerate systems or
access the celilo database directly, and SHALL NOT import from the celilo backend.

#### Scenario: Provider hook receives injected context

- **WHEN** the celilo bridge invokes a provider's `on_system_event` hook
- **THEN** the hook SHALL receive its own injected capability functions, config,
  and secrets (as `on_install` does)
- **AND** perform registration through those injected functions only

### Requirement: System identity uses the infra namespace

Auto-registered system identity records SHALL be written under
`<hostname>.infra.<zone>`, not `<hostname>.<zone>`. The bare form shares a
namespace with `public_web` service hostnames — a system named `www` would
otherwise clobber the `www.<domain>` service record. The `infra` label keeps
operator-facing system identity (container IPs, convenience `ssh` names) disjoint
from public service FQDNs owned by `public_web`.

#### Scenario: System identity does not collide with a service FQDN

- **WHEN** a system named `www` auto-registers
- **AND** a `public_web` service also publishes `www.<domain>`
- **THEN** the system record SHALL be `www.infra.<domain>`
- **AND** the service record `www.<domain>` SHALL be unaffected

### Requirement: Registration is idempotent in both directions

Registering an already-present record SHALL be an overwrite no-op, and deleting
an already-absent record SHALL be a no-op success. This makes the event bus's
at-least-once delivery and retry semantics safe.

#### Scenario: Duplicate registration and delete are no-ops

- **WHEN** a record that already exists is registered again
- **THEN** the operation SHALL succeed with no change
- **AND** deleting a record that is already gone SHALL likewise succeed
