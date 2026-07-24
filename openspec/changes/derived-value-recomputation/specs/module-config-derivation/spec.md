## ADDED Requirements

### Requirement: Derived values are computed on demand, not persisted

The system SHALL recompute every derived module-config variable (any variable whose value
comes from a `derive_from` template or a non-`user` source) each time the resolution context
is built, and SHALL NOT persist derived values into `module_configs`. The `module_configs`
table SHALL store only user-provided config; the resolution context is the single source of
truth for the full merged configuration.

#### Scenario: Upstream change reflected without manual re-derive

- **WHEN** a capability provider is redeployed with different capability data
- **AND** a consumer module that derives a value from that capability is deployed again
- **THEN** the consumer's derived value SHALL reflect the current upstream data
- **AND** no stale snapshot from a previous build SHALL be read from `module_configs`

#### Scenario: Derived value absent from user config store

- **WHEN** a module with derived variables completes a deploy
- **THEN** `module_configs` SHALL contain only the user-provided rows for that module
- **AND** SHALL NOT contain rows for the derived variables

### Requirement: User and derived config are distinguishable

The `module_configs` table SHALL carry a `source` marking each row's origin so that readers
can distinguish user-provided config from any retained derived/infrastructure row. CLI config
display SHALL never present a derived value as if the user set it.

#### Scenario: config get separates derived values

- **WHEN** an operator runs `module config get` for a module with both user and derived values
- **THEN** derived values SHALL appear in a clearly-labeled separate section (or a `--resolved` view)
- **AND** user-provided values SHALL appear as the module's own config

### Requirement: Setting a derived variable is rejected

`module config set` SHALL only allow setting variables whose source is `user`, and SHALL
reject an attempt to set a derived (non-`user`) variable with an actionable error message.

#### Scenario: Reject setting a derived variable

- **WHEN** an operator runs `module config set <module> <var>` for a variable that is derived
- **THEN** the command SHALL fail with an error explaining the variable is derived and cannot be set directly
