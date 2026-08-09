## MODIFIED Requirements

### Requirement: registerHost publishes a public A record

The `dns_registrar` capability SHALL expose `registerHost(request)`, where
`request` is `{ fqdn: string }`. Calling it SHALL register or update the public A
record for `fqdn`, returning the provider's `HookResult`. Consumers SHALL obtain
the capability via `context.capabilities.dns_registrar` and SHALL NOT pass the
parent domain explicitly.

A consumer SHALL NOT supply the address to publish. The request carries no `ip`
field; see the source-IP requirement below.

#### Scenario: Consumer registers a hostname

- **WHEN** a consumer module calls `registerHost({ fqdn: "www.example.net" })`
- **THEN** the provider SHALL set the public A record for `www.example.net`
- **AND** the call SHALL return a `HookResult`

#### Scenario: The contract offers no way to supply an address

- **WHEN** a consumer attempts to pass an address to `registerHost`
- **THEN** the request type SHALL NOT accept it

### Requirement: The published address is always source-detected

The address published for an FQDN SHALL be the source IP observed by the
provider's DDNS endpoint, re-derived on every assert. No consumer, module or
framework component SHALL store, pass, or otherwise supply that address.

This is the whole of the mechanism, not a default. An address supplied once and
replayed later cannot stay correct: it has no expiry, no re-derivation and no
validation, so it is right until the fleet's external address moves and silently
wrong from then on. The source IP of the update is by construction the address
the internet must dial, so it is correct across an address change with nothing
stored.

#### Scenario: Registration detects the address

- **WHEN** a consumer calls `registerHost({ fqdn: "www.example.net" })`
- **THEN** the record value SHALL be the source IP observed by the provider's DDNS endpoint

#### Scenario: The external address changes

- **WHEN** the fleet's external address changes after a hostname was registered
- **THEN** the next assert SHALL publish the new address
- **AND** no stored value SHALL cause the previous address to be republished

### Requirement: Registrations modify PUBLIC DNS with the externally-reachable IP

The capability SHALL update what the public internet resolves for the FQDN. The
address published SHALL be the externally-reachable ingress address, never an
internal / RFC-1918 address. Publishing an internal address as a public record
SHALL be treated as a defect.

Because the address is source-detected rather than supplied, a consumer cannot
publish an internal address by passing one. A provider SHALL nonetheless reject
an RFC-1918 value if one reaches the point of publication by any route.

#### Scenario: An internal address is never published

- **WHEN** a value destined for a public A record is an RFC-1918 address
- **THEN** the provider SHALL fail rather than publish it

### Requirement: A provider's success response is not evidence of publication

A `HookResult` reporting success from a `dns_registrar` provider SHALL be treated
as a claim about an API call, not as evidence that the public record was changed.
No component SHALL report a hostname as publicly reachable on the strength of the
provider's response alone.

This is not defensive pessimism. Namecheap's DDNS endpoint returns
`<ErrCount>0</ErrCount>` with the requested address echoed back for a `www` host
whose record it does not apply the update to; the authoritative servers continue
serving the previous value indefinitely. A design that trusts the response
records a registration, logs a success, and leaves the name pointing wherever it
already pointed.

#### Scenario: The registrar reports success without publishing

- **WHEN** a provider returns a successful `HookResult` for a hostname
- **AND** the public A record for that hostname does not change
- **THEN** the hostname SHALL NOT be reported as published
- **AND** the divergence SHALL be detectable by resolution from outside the fleet

### Requirement: Successful registrations are recorded in a ledger

The framework SHALL record every successful `registerHost` call in the
`dns_registrations` ledger, capturing FQDN, the provider module, the consumer
module, and the registered/refreshed timestamps. The ledger SHALL NOT record the
published address: it is observable on demand from public DNS, and a stored copy
is one careless read away from becoming an instruction again — which is the
defect this change removes. Failed calls and `MissingProviderInputError` outcomes
SHALL NOT be recorded. The ledger SHALL be viewable read-only via `celilo dns
registrations`, showing module names (never UUIDs).

Re-registering an existing FQDN SHALL NOT discard the record of which module
originally introduced it. The ledger's purpose is to record who asked for a name;
a recovery action that re-asserts many names SHALL NOT rewrite them all to its
own module.

#### Scenario: Ledger records a registration

- **WHEN** a consumer's `registerHost` call succeeds
- **THEN** a ledger row SHALL be written with the provider name, consumer name, FQDN, and timestamps
- **AND** `celilo dns registrations` SHALL list that row using module names

#### Scenario: The ledger holds no address

- **WHEN** any registration is recorded
- **THEN** no published address SHALL be stored with it

#### Scenario: Failed registration is not recorded

- **WHEN** a `registerHost` call throws (including `MissingProviderInputError`)
- **THEN** no ledger row SHALL be written for that call

#### Scenario: A blanket re-assert preserves attribution

- **WHEN** one module re-asserts a hostname that a different module originally registered
- **THEN** the ledger SHALL still identify the module that introduced the hostname

### Requirement: Providers refresh registrations on a timer

Every `dns_registrar` provider SHALL implement a `refresh_registrations` hook
and subscribe it to a `timer.tick.*` event. The framework SHALL inject the
provider's ledger rows as the hook's `registrations` input (module scripts SHALL
NOT read the celilo DB directly). The hook SHALL re-assert each registration
against the underlying DNS API and SHALL fail loudly if any registration cannot
be re-asserted. On success, the framework SHALL stamp those rows as refreshed.

Each re-assert SHALL re-derive the address by source detection. A refresh SHALL
NOT publish any address carried in the ledger row, because no row carries one —
a refresh that replays a recorded address can overwrite a correct record with a
stale one, which is a worse outcome than not refreshing at all.

#### Scenario: Periodic refresh re-asserts every record

- **WHEN** a subscribed `timer.tick.*` event fires
- **THEN** the framework SHALL invoke `refresh_registrations` with the provider's ledger rows
- **AND** the hook SHALL re-send each registration to the DNS API with no supplied address
- **AND** on success the affected ledger rows SHALL have their refreshed timestamp updated

#### Scenario: A refresh repairs a record after the address moves

- **WHEN** the fleet's external address has changed since a hostname was registered
- **THEN** the next refresh SHALL publish the new address for that hostname
- **AND** a record that is currently correct SHALL NOT be changed by the refresh

#### Scenario: A record that cannot be re-asserted fails loudly

- **WHEN** any registration in the batch cannot be re-asserted to the DNS API
- **THEN** the `refresh_registrations` hook SHALL fail rather than silently skip it
</content>
