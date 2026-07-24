## ADDED Requirements

### Requirement: Derivation is declared in the module manifest, not in core

A module SHALL declare how a variable is derived using a `derive_from` template in its
manifest, and Celilo core SHALL resolve it generically. Core SHALL contain no
module-specific derivation logic. A user-provided value for a variable SHALL always take
precedence over its derivation.

Supported template tokens SHALL include `$system:key`, `$system_secret:key`,
`{module_variable}`, `$capability:name.path`, and plain-text interpolation of these.

#### Scenario: System config reference

- **WHEN** a variable declares `derive_from: "$system:primary_domain"` and the user has not set it
- **THEN** the resolved value SHALL be the current `system` config value for `primary_domain`

#### Scenario: Interpolation across module variables

- **WHEN** a variable declares `derive_from: "{hostname}.{primary_domain}"`
- **THEN** the resolved value SHALL be the two module variables joined (e.g. `dns-ext.example.net`)

#### Scenario: User value wins over derivation

- **WHEN** a variable has a `derive_from` template and the user has explicitly set that variable
- **THEN** the user-provided value SHALL be used and derivation SHALL be skipped

### Requirement: Authors can inspect derivation

The system SHALL provide `module config show-derived <module>` that, for each derived
variable, displays its `derive_from` template, the resolved source values, and the final
derived value, so authors can debug derivations.

#### Scenario: Show derivation steps

- **WHEN** an author runs `module config show-derived <module>` for a module with derived variables
- **THEN** the output SHALL list each derived variable with its template, resolved sources, and final value
