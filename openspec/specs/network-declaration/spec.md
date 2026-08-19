# Network Declaration

## Purpose

A network — a name and a subnet — is celilo's to define, not a module's to
write. A module may declare that it needs a network to exist and may read its
value, but it has no path to create one.

This reverses the position `progressive-zone-disclosure` originally took, that
addressing is owned by the modules that supply each network. A module writing a
network definition at hook time makes that value invisible to every consumer
constructed before the hook ran: the firewall could not attribute `wg0`, and on
a firewall with a recorded baseline it would have isolated the admin VPN
(celilo#759).

What does not change is that nothing is seeded. `system init` writes no network
addressing. A network comes into existence only when something first needs it,
and the question is asked over the event bus through the cross-module ensure
interview, so deploys stay headless and answerable by whatever responder is
attached. The only thing that moved is who answers.

## Requirements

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

### Requirement: A well-known network is offered a default, never seeded one

When the ensure interview asks for an undefined network with a well-known name, it SHALL offer
a suggested range the operator may accept or override. The system SHALL NOT write any
`network.<name>.subnet` row until the operator answers, and `system init` SHALL seed none.

#### Scenario: A newcomer is offered a working answer

- **WHEN** a module requires a well-known network that is undefined
- **THEN** the interview SHALL present a suggested range for it
- **AND** accepting the suggestion SHALL define the network

#### Scenario: A fresh install still knows nothing

- **WHEN** `system init` completes on a new management server
- **THEN** no `network.<name>.subnet` row SHALL exist
- **AND** the set of deployable zones SHALL be empty until a network is defined

### Requirement: Network and DNS addressing carry no defaults

Superseded in part, from `progressive-zone-disclosure`. The prohibition on SEEDED defaults is
retained in full: system-config schema SHALL NOT provide default values for zone subnets,
gateways or VLANs, and `system init` SHALL seed none of them.

What changes is the ownership sentence that accompanied it. Addressing is NOT owned by "the
modules that actually supply each network". Networks are celilo's to define; a module may
require one and read it, and SHALL NOT write one. The imperative `applySystemConfig` writes
that implemented the original reading are deleted.

#### Scenario: A module cannot supply addressing

- **WHEN** a module that supplies a network is deployed
- **THEN** it SHALL NOT write that network's subnet
- **AND** the network SHALL have been defined before the deploy proceeded
