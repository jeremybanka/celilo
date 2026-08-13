## MODIFIED Requirements

### Requirement: Monitors schedule a check and route its failures

A monitor SHALL bind a thing to check, a cadence, a severity, and an escalation
policy. Two kinds SHALL be supported: `module_hook`, which runs a module's
`health_check` hook, and `builtin_check`, which runs one of celilo's own
system-audit checks independently of the others.

The two kinds SHALL differ in where their cadence and enabled state come from. A
`builtin_check` targets a fleet-level check with no module and no manifest, so
nothing suggests its cadence: the monitor itself SHALL carry it, and an operator
SHALL be able to change it after creation without removing and recreating the
monitor. A `module_hook` targets a module whose manifest MAY suggest a cadence,
so its cadence and whether it is watched at all SHALL be resolved at read time
from the module's per-module policy, not carried on the monitor.

Severity and escalation policy SHALL remain properties of the monitor for both
kinds. No manifest suggests either, so there is nothing to reconcile at read time.

Each monitor SHALL declare the severity applied to its `fail` results and whether
alerts it raises may be suppressed. Monitors watching the alerting system itself
SHALL be marked unsuppressible, so that a cascading failure cannot silence the
component reporting it.

#### Scenario: A built-in check is scheduled independently

- **WHEN** a monitor of kind `builtin_check` targeting machine reachability is due
- **THEN** the system runs that audit check without running the other audit
  categories
- **AND** produces failing keys of the form `builtin:machines_reachable/machine:<hostname>`

#### Scenario: A built-in check's cadence is changed after creation

- **GIVEN** an existing `builtin_check` monitor
- **WHEN** the operator sets a new cadence for it
- **THEN** the check SHALL run on the new cadence
- **AND** its alert history SHALL be preserved

#### Scenario: A module monitor takes its cadence from per-module policy

- **GIVEN** a `module_hook` monitor for a module whose effective health-check
  cadence is 1h
- **WHEN** the sweep decides whether the monitor is due
- **THEN** it SHALL use 1h

#### Scenario: Monitors run independently of one another

- **WHEN** a `builtin_check` monitor and a `module_hook` monitor are both
  configured
- **THEN** each runs on its own cadence
- **AND** a failure of one SHALL NOT prevent the other from running

#### Scenario: A self-monitor is unsuppressible

- **GIVEN** a monitor marked `suppressible: false`
- **WHEN** an ancestor alert is firing that would otherwise suppress its alerts
- **THEN** those alerts SHALL still notify

#### Scenario: Severity is configured per monitor

- **WHEN** a monitor with severity `critical` reports an item with status `fail`
- **THEN** the resulting alert SHALL carry severity `critical`

### Requirement: Unmonitored modules are surfaced, not silently trusted

The system SHALL raise a finding for any deployed module that cannot be observed:
one that declares no `health_check` hook, or that declares one whose effective
cadence leaves it unscheduled.

A module that has never been successfully checked is not a neutral absence of
information — it is unverified infrastructure, and it fails in exactly the way a
broken module does, only later and with less warning. Once checks are scheduled,
this state is durable rather than transient: a monitored module resolves to
healthy or failing within one interval, so anything still unobserved is
structurally blind, not merely new.

An effective cadence of `manual` SHALL NOT raise this finding. The requirement
guards against blindness nobody chose; `manual` is a recorded decision, visible
in the module's status and removable at any time. A finding raised by an
operator's explicit opt-out asks for the action they just declined, so no
operator action can clear it.

This check SHALL be cheap: it reads the module roster and the resolved cadences,
and SHALL NOT contact any remote system.

#### Scenario: A deployed module declares no health check hook

- **WHEN** a module is deployed whose manifest has no `health_check` hook
- **THEN** a finding SHALL identify it as unobservable

#### Scenario: A deployed module has a hook but no cadence

- **WHEN** a module declaring a `health_check` hook has no cadence from either
  its manifest or an operator override
- **THEN** a finding SHALL identify it as unmonitored

#### Scenario: An explicit opt-out raises no coverage finding

- **GIVEN** a module declaring a `health_check` hook
- **WHEN** its effective cadence is `manual`
- **THEN** no coverage finding SHALL be raised for it

#### Scenario: A monitored module produces no coverage finding

- **WHEN** a module declaring a `health_check` hook has a schedulable effective
  cadence
- **THEN** no coverage finding SHALL be raised for it, regardless of whether its
  checks currently pass
