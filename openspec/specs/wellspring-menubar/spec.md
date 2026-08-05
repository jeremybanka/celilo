# wellspring-menubar Specification

## Purpose

wellspring's always-visible surface, and the rules that keep it honest about
what it has actually looked at.

A menu bar wants to poll, and polling the full ladder means continuous ICMP, TCP
and HTTPS to third parties forever, on a laptop that is usually fine. So
evaluation is split: a **quick** tier answerable entirely from local state, and
the probing rungs. The menu bar runs only the quick tier — on its schedule and
on open alike — because the expensive tier is slowest exactly when the network
is broken, which is the only time anyone looks at the icon.

Everything else here follows from the cost of that trade. A tick has not looked
at transit, captive, app, resolution or fleet, so the icon must be able to say
"passed, but only cheaply" as something visibly different from "passed"; the
menu must name what went unevaluated; and the periodic evaluation must record
what it saw, so a fault's grace window reflects continuous observation rather
than the moments an operator happened to run the tool.
## Requirements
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

### Requirement: The menu bar mutates only where a way back was recorded

A remediation SHALL be selectable from the menu only when its inverse was
captured and persisted. A remediation whose inverse could not be captured SHALL
NOT be selectable, and SHALL be presented as a command for the operator to run.

Reversing the most recent action SHALL be available from the menu.

#### Scenario: A remediation with a recorded inverse

- **WHEN** the operator selects a remediation whose inverse was captured
- **THEN** the inverse SHALL be persisted before the mutation runs
- **AND** the mutation SHALL NOT run if that record could not be persisted

#### Scenario: A remediation with no recorded inverse

- **WHEN** a remediation's prior state could not be read
- **THEN** it SHALL NOT be selectable from the menu
- **AND** it SHALL be shown as a command to run

#### Scenario: Reversing from the menu

- **GIVEN** a remediation has been performed from the menu
- **WHEN** the operator selects the reverse action
- **THEN** the setting SHALL return to the value recorded before the change

#### Scenario: Toggling a tunnel

- **WHEN** a tunnel is up and the operator selects bringing it down, or it is
  down and they select bringing it up
- **THEN** the tunnel SHALL be toggled
- **AND** the reverse SHALL be recorded, since it is capturable without reading
  any prior state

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

