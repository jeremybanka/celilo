## ADDED Requirements

### Requirement: A quick evaluation runs only what costs nothing

wellspring SHALL provide an evaluation that runs only the rungs answerable from
already-collected system state, issuing no probe that leaves the host. It SHALL
report which rungs it evaluated and which it did not.

The quick evaluation SHALL NOT emit findings for rungs it did not run, and SHALL
NOT represent an unevaluated rung as passing.

#### Scenario: The quick evaluation issues no off-host traffic

- **WHEN** the quick evaluation runs
- **THEN** no ICMP, transport or protocol probe SHALL be issued to any host
- **AND** the rungs that require one SHALL be reported as not evaluated

#### Scenario: The quick evaluation still catches a configuration fault

- **GIVEN** a network service configured with a resolver its DHCP lease did not
  offer
- **WHEN** the quick evaluation runs
- **THEN** the divergence finding SHALL be produced, because it requires no probe

#### Scenario: A rung's configuration reasoning is separable from its probes

- **WHEN** a rung both reads configuration and probes
- **THEN** its configuration findings SHALL be obtainable without running its
  probes

### Requirement: The menu bar states the coverage it actually has

The menu bar surface SHALL distinguish "everything evaluated passed, and the
full ladder ran recently" from "everything evaluated passed, but only the quick
tier has run". These SHALL be visually distinct.

It SHALL name the rungs covered by the current state, and SHALL report when the
full ladder last completed.

#### Scenario: Only the quick tier has run

- **GIVEN** the periodic quick evaluation has run and the full ladder has not
- **WHEN** every quick rung passes
- **THEN** the icon SHALL NOT indicate the same state as a full passing run
- **AND** the menu SHALL state which rungs have not been evaluated

#### Scenario: A fault found by the quick tier

- **WHEN** the quick evaluation produces an unsuppressed fault
- **THEN** the icon SHALL indicate a fault
- **AND** the menu SHALL lead with the same root cause the report would

#### Scenario: Full ladder staleness is visible

- **WHEN** the menu is displayed
- **THEN** it SHALL state how long ago the full ladder last completed, or that
  it has not

### Requirement: The menu derives from the same evaluation as every other surface

The menu bar output SHALL be rendered from the same report structure as the
rendered report, the structured output and the interactive view. It SHALL NOT
compute its own suppression, root cause or remediation set.

#### Scenario: The surfaces agree

- **WHEN** the menu and the structured output are produced from the same state
- **THEN** both SHALL contain the same findings, the same suppression
  relationships and the same root cause

### Requirement: The menu bar performs no mutation

Selecting a finding that has a remediation SHALL open the interactive view
rather than performing the remediation.

#### Scenario: A remediable finding is selected

- **WHEN** the operator selects a finding that has a fireable remediation
- **THEN** the remediation SHALL NOT be performed by that selection
- **AND** the interactive view SHALL be opened, where the existing confirmation
  and recorded inverse apply

### Requirement: The periodic evaluation observes without acting

The periodic evaluation SHALL record each finding's observation into the local
store, so that the grace window reflects continuous observation rather than
sampling at the moments an operator happened to run the tool.

Store writes SHALL be atomic, so that concurrent writes from a periodic
evaluation and an interactive run cannot leave a partially written file.

#### Scenario: The grace window advances between manual runs

- **GIVEN** a fault present continuously
- **WHEN** the periodic evaluation observes it across the grace window
- **THEN** it SHALL become actionable without an operator having run the tool

#### Scenario: Concurrent writes do not corrupt the store

- **WHEN** a periodic evaluation and an interactive run write the store
  concurrently
- **THEN** the store SHALL remain readable
- **AND** at most one observation SHALL be lost
