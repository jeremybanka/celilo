## MODIFIED Requirements

### Requirement: Providers refresh registrations on a timer

Every `dns_registrar` provider SHALL implement a `refresh_registrations` hook
and subscribe it to a `timer.tick.*` event. The framework SHALL inject the
provider's ledger rows as the hook's `registrations` input (module scripts SHALL
NOT read the celilo DB directly). The hook SHALL re-assert each registration
against the underlying DNS API and SHALL fail loudly if any registration cannot
be re-asserted. On success, the framework SHALL stamp those rows as refreshed.

A refresh SHALL NOT publish an address that was neither observed during this
assert nor explicitly declared as a durable pin. A value recorded at some earlier
registration is evidence of what was published then, not an instruction for what
to publish now: re-asserting it can overwrite a correct record with a stale one,
which is a worse outcome than not refreshing at all.

#### Scenario: Periodic refresh re-asserts every record

- **WHEN** a subscribed `timer.tick.*` event fires
- **THEN** the framework SHALL invoke `refresh_registrations` with the provider's ledger rows
- **AND** the hook SHALL re-send each registration to the DNS API
- **AND** on success the affected ledger rows SHALL have their refreshed timestamp updated

#### Scenario: A record that cannot be re-asserted fails loudly

- **WHEN** any registration in the batch cannot be re-asserted to the DNS API
- **THEN** the `refresh_registrations` hook SHALL fail rather than silently skip it

#### Scenario: A refresh never re-publishes a recorded address as an instruction

- **WHEN** a ledger row carries an address recorded at registration time and not declared a durable pin
- **THEN** the refresh SHALL re-derive the address (source-IP detection) rather than sending the recorded one
- **AND** a record that is currently correct SHALL NOT be changed by the refresh

#### Scenario: The external address has changed since registration

- **WHEN** the fleet's external address changes after a hostname was registered
- **THEN** the next refresh SHALL publish the new address for that hostname
- **AND** no ledger row SHALL cause the previous address to be republished

### Requirement: Successful registrations are recorded in a ledger

The framework SHALL record every successful `registerHost` call in the
`dns_registrations` ledger, capturing FQDN, IP (or `auto` when source-detected),
the provider module, the consumer module, and the registered/refreshed
timestamps. Failed calls and `MissingProviderInputError` outcomes SHALL NOT be
recorded. The ledger SHALL be viewable read-only via `celilo dns registrations`,
showing module names (never UUIDs).

Re-registering an existing FQDN SHALL NOT discard the record of which module
originally introduced it. The ledger's purpose is to record who asked for a name;
a recovery action that re-asserts many names SHALL NOT rewrite them all to its
own module.

#### Scenario: Ledger records a registration

- **WHEN** a consumer's `registerHost` call succeeds
- **THEN** a ledger row SHALL be written with the provider name, consumer name, FQDN, IP (or `auto`), and timestamps
- **AND** `celilo dns registrations` SHALL list that row using module names

#### Scenario: Failed registration is not recorded

- **WHEN** a `registerHost` call throws (including `MissingProviderInputError`)
- **THEN** no ledger row SHALL be written for that call

#### Scenario: A blanket re-assert preserves attribution

- **WHEN** one module re-asserts a hostname that a different module originally registered
- **THEN** the ledger SHALL still identify the module that introduced the hostname
</content>
