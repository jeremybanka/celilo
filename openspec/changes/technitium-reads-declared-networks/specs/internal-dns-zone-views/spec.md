## MODIFIED Requirements

### Requirement: Split-horizon view membership follows declared networks

The internal DNS provider SHALL build its split-horizon view map from the assembled
declared-network set. It SHALL NOT enumerate networks through per-zone configuration
variables, so that a network declared to celilo is served without any change to the module.

#### Scenario: A newly declared network is served without a module change

- **WHEN** a new network is declared to celilo
- **AND** the internal DNS provider next reconciles its records
- **THEN** clients whose source address falls in that network SHALL receive the in-zone answer
- **AND** no manifest variable, type declaration or module code change SHALL have been required

#### Scenario: The internal range keeps the NAT-oriented answer

- **WHEN** a client's source address falls within the `internal` network
- **THEN** it SHALL receive the natIp answer rather than the in-zone answer
- **AND** every other declared network's clients SHALL receive the in-zone answer

## ADDED Requirements

### Requirement: A query matching no view is observable

When a query for a fronted host matches no view, the system SHALL emit an event identifying the
querying source. It SHALL NOT substitute a permissive fallback answer.

#### Scenario: Undeclared source is reported rather than silently unanswered

- **WHEN** a query arrives from a source address in no declared network
- **THEN** the response SHALL remain empty (fail closed)
- **AND** an event SHALL record the source address and the name queried
- **AND** that event SHALL be visible to the operator as an alert
