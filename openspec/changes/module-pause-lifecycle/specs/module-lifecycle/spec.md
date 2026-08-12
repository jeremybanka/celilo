## ADDED Requirements

### Requirement: Provider removal disregards paused dependents

Removing a module that provides capabilities SHALL be refused when another installed module
depends on one of those capabilities, naming the modules responsible. A module that is
**paused** SHALL NOT count as a dependent for this purpose, because a paused module cannot
return to service without a redeploy, and that redeploy re-resolves its capabilities against
whatever providers exist at that time.

The dependency relation SHALL treat a module as depending on a capability if it declares that
capability under either `requires` or `optional`. A refusal SHALL state which of the two
declarations makes each module a dependent, so an operator can tell a hard prerequisite from
an optional one and knows what pausing it implies.

This requirement deliberately does NOT exempt a dependent merely because another installed
module provides the same capability. Whether celilo should reason about provider
substitutability is a separate question, tracked in celilo#683; pausing is the mechanism this
change relies on.

#### Scenario: Removal is refused when a live consumer depends on the provider

- **WHEN** removal is requested for a module providing a capability that an installed,
  unpaused module declares under `requires`
- **THEN** celilo SHALL refuse the removal and SHALL name that consumer

#### Scenario: Removal proceeds when every dependent is paused

- **WHEN** removal is requested for a provider and every installed module depending on its
  capabilities is paused
- **THEN** celilo SHALL allow the removal

#### Scenario: A partially paused dependent set still blocks

- **WHEN** removal is requested for a provider, some of its dependents are paused and at
  least one is not
- **THEN** celilo SHALL refuse the removal and SHALL name only the dependents that are not
  paused

#### Scenario: An optional dependent is counted and identified as optional

- **WHEN** removal is requested for a provider whose only dependent declares the capability
  under `optional`, and that dependent is not paused
- **THEN** celilo SHALL refuse the removal and SHALL identify the dependency as optional
  rather than required

#### Scenario: Another provider existing does not by itself permit removal

- **WHEN** removal is requested for a provider, another installed module provides the same
  capability, and an unpaused module depends on it
- **THEN** celilo SHALL refuse the removal
