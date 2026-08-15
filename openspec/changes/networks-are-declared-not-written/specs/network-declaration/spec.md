## ADDED Requirements

### Requirement: celilo owns the network namespace

Networks SHALL be defined only in celilo's own configuration. A module SHALL NOT write
`network.<name>.subnet`. A module MAY require that a network exist and MAY read its value.

#### Scenario: A module cannot define a network

- **WHEN** a module hook attempts to write `network.<name>.subnet`
- **THEN** the write SHALL be rejected
- **AND** the module SHALL have no path to create a network definition

#### Scenario: The network outlives the module that required it

- **GIVEN** a module requiring a network has been deployed
- **WHEN** that module is removed and its configuration is scrubbed from its host
- **THEN** the network SHALL remain defined
- **AND** it SHALL simply be unused

### Requirement: A required network is ensured before the deploy proceeds

A module SHALL declare required networks by name under `requires.networks`. When a required
network is undefined, the system SHALL raise the cross-module ensure interview to obtain a
value before the deploy continues, and SHALL NOT deploy the module with the network undefined.

#### Scenario: Undefined required network asks the operator

- **WHEN** a module requiring a network is deployed
- **AND** no `network.<name>.subnet` is defined for it
- **THEN** the operator SHALL be asked for the range through the ensure interview
- **AND** the deploy SHALL proceed only once the network is defined

#### Scenario: The value is available before any hook runs

- **GIVEN** a module requiring a network has been configured
- **WHEN** its first hook executes
- **THEN** the network SHALL already be defined
- **AND** a consumer reading declared networks during that hook run SHALL see it, whether it
  reads eagerly or at point of use
