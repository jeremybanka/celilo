## ADDED Requirements

### Requirement: Setting a base value derives its dependent keys

The system config schema SHALL mark base keys with `base_value: true` and their
dependents with `derived_from: { source, function }`. When a user sets a base key,
Celilo SHALL compute and persist each derived key using the named derivation function.
The only function required initially SHALL be `first_usable_ip(cidr)`, which returns the
first usable IP of a subnet (network address + 1).

#### Scenario: Setting a zone subnet derives its gateway

- **WHEN** a user runs `system config set network.dmz.subnet 10.0.10.0/24`
- **THEN** Celilo SHALL persist `network.dmz.subnet` as the base value
- **AND** SHALL derive and persist `network.dmz.gateway` as the subnet's first usable IP

#### Scenario: Changing the base re-derives dependents

- **WHEN** a user changes an already-set zone subnet to a different CIDR
- **THEN** Celilo SHALL re-derive that zone's gateway from the new subnet

### Requirement: A user may override a derived value

Explicitly setting a derived key SHALL store the user's value as an override and SHALL
NOT trigger re-derivation for that set operation.

#### Scenario: Manual gateway override is honored

- **WHEN** a user runs `system config set network.dmz.gateway 10.0.10.254` after the subnet was set
- **THEN** Celilo SHALL store the overridden gateway value rather than re-deriving it

### Requirement: System config values are schema-validated

Celilo SHALL validate a config key against the YAML schema before storing it: the key
must exist, and the value must satisfy its declared type, pattern, integer range, or
email format. Derived values SHALL also pass schema validation.

#### Scenario: Invalid value is rejected

- **WHEN** a user sets a VLAN key to a non-integer or an out-of-range value
- **THEN** Celilo SHALL reject the set with a validation error naming the constraint

#### Scenario: Unknown key is rejected

- **WHEN** a user sets a key not present in the schema
- **THEN** Celilo SHALL reject the set and list the valid keys
