## ADDED Requirements

### Requirement: The management network gets a split-horizon view

The internal resolver's view set SHALL include the management network, so queries originating from the celilo control plane resolve to an in-zone address rather than falling through to the public record.

#### Scenario: Control-plane query for a fronted hostname

- **WHEN** the management server queries the internal resolver for a fronted hostname
- **THEN** it SHALL receive an address reachable from its own network
- **AND** it SHALL NOT receive the public address that would require hairpinning

#### Scenario: Management network absent from the view set

- **WHEN** no management network is recorded
- **THEN** the resolver SHALL NOT silently answer such queries with an empty result as though the name did not exist
