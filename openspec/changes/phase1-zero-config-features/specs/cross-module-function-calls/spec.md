## ADDED Requirements

### Requirement: A module can invoke a function on a capability provider

A consumer module SHALL declare `requires_function_calls` entries naming a target
capability, function, invocation phase, parameters, and return storage. During the
consumer's configuration phase, Celilo SHALL resolve which imported module provides that
capability, invoke the named function with the declared parameters, and store the return
values as the consumer's module config.

#### Scenario: Consumer obtains a value from the provider at configuration

- **WHEN** Caddy declares a `requires_function_calls` entry for `dns_external.generate_tsig_key`
- **THEN** during Caddy's configuration phase Celilo SHALL find the module providing `dns_external`
- **AND** SHALL invoke `generate_tsig_key` and store the returned value as Caddy's `ddns_tsig_key`

#### Scenario: No provider for the requested capability

- **WHEN** no imported module provides the requested capability
- **THEN** Celilo SHALL fail with an error naming the missing capability and function

### Requirement: Secret return values are encrypted at rest

A provider function's output field typed `secret` SHALL be stored encrypted, never in
plaintext, and SHALL be shared as a single source of truth between provider and consumer
so the two cannot drift.

#### Scenario: TSIG key stored encrypted and shared

- **WHEN** `generate_tsig_key` returns a `tsig_secret` typed `secret`
- **THEN** Celilo SHALL store it encrypted
- **AND** both `dns-external` (Knot DDNS auth) and `caddy` (RFC2136 ACME provider) SHALL use the same key value

### Requirement: Function invocation is idempotent

Re-invoking a generator function SHALL return the existing value rather than creating a
new one, so repeated generate/deploy cycles do not rotate a shared secret unexpectedly.

#### Scenario: Second invocation returns the same key

- **WHEN** `generate_tsig_key` is invoked a second time for the same key name
- **THEN** Celilo SHALL return the previously generated key, not a new one
