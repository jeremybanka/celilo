## ADDED Requirements

### Requirement: A module declares the networks it creates

A module that brings a network into existence SHALL declare it in its manifest under
`provides.networks`, with a name and a subnet given as a variable reference resolvable from the
module's own configuration. A module SHALL NOT publish a network by writing
`network.<name>.subnet` into system config from a hook.

#### Scenario: Declaration is effective before any hook runs

- **WHEN** a module declaring `provides.networks` has been configured
- **AND** no hook of that module has yet executed
- **THEN** the declared network SHALL appear in the assembled declared-network set
- **AND** a consumer reading that set SHALL see it without the module having been deployed

#### Scenario: An interface on a declared network is attributable on first converge

- **GIVEN** a module declares a network and creates an interface addressed within it
- **WHEN** the firewall converges during that same hook run
- **THEN** the interface SHALL classify as that network's leg
- **AND** the converge SHALL NOT refuse, and SHALL NOT isolate the interface

### Requirement: Declared networks assemble from declarations and operator config

The declared-network set SHALL be the union of operator-set `network.<name>.subnet` system
config and `provides.networks` across configured modules. `external` SHALL be excluded from the
set regardless of source, because it is the routability residual and is never subnet-matched.

#### Scenario: Two claimants on one name is an error

- **WHEN** two modules declare a network with the same name
- **OR** a module declares a name an operator has also set in system config
- **THEN** validation SHALL fail, naming both claimants and the name in conflict
- **AND** the set SHALL NOT silently resolve to either value
