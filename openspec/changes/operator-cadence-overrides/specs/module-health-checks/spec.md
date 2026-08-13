## MODIFIED Requirements

### Requirement: Scheduled health checks

A module's `health_check` hook SHALL be runnable on a recurring schedule without
operator interaction, in addition to the existing on-demand invocation. The
module manifest MAY declare `hooks.health_check.interval` as the author's
SUGGESTED cadence; an operator override SHALL take precedence, surviving module
upgrades.

The effective cadence SHALL be resolved at read time — override, else the
manifest's suggestion — and SHALL NOT be materialised into storage at deploy
time. A cadence seeded once at first deploy and never reconsulted leaves an
author's corrected interval permanently unable to reach an existing install, with
nothing an operator can read to discover it.

An effective cadence of `manual` SHALL mean the module is not watched: the hook
SHALL NOT run on a schedule, and any alerts raised by its prior scheduled runs
SHALL be resolved when the cadence becomes `manual`. Removing the override SHALL
return the module to its manifest's suggestion, and to being watched if one is
declared.

Declaring an interval is hook metadata, not a declarative check definition — it
says how often to run the author's script, never what the script must check.

#### Scenario: Module suggests an interval and no override exists

- **WHEN** a module declaring `hooks.health_check.interval: 15m` is deployed
- **THEN** the hook SHALL run unattended every 15 minutes

#### Scenario: Operator overrides the suggested interval

- **WHEN** the operator sets a health-check cadence of 1h for a module whose
  manifest suggests 15m
- **THEN** the hook SHALL run hourly
- **AND** a later module upgrade changing the suggested interval SHALL NOT alter
  the operator's setting

#### Scenario: A corrected suggestion reaches an un-overridden module

- **GIVEN** a deployed module with no operator override
- **WHEN** it is upgraded to a version whose manifest suggests a different
  interval
- **THEN** the hook SHALL run on the new suggested cadence with no operator
  action

#### Scenario: Operator stops watching a module

- **WHEN** the operator sets a module's health-check cadence to `manual`
- **THEN** the hook SHALL NOT run on a schedule
- **AND** any alerts raised by its scheduled runs SHALL be resolved

#### Scenario: Operator resumes watching a module

- **GIVEN** a module whose health-check cadence is overridden to `manual`
- **WHEN** the operator removes the override
- **THEN** the hook SHALL run on the cadence its manifest suggests

#### Scenario: Module declares no interval

- **WHEN** a module is deployed whose manifest omits
  `hooks.health_check.interval`
- **THEN** the hook SHALL NOT run on a schedule
- **AND** the operator MAY set a cadence to start it

#### Scenario: Interval below the sweep floor is rejected

- **WHEN** a manifest declares a `health_check` interval shorter than the monitor
  sweep interval, or an operator sets such an override
- **THEN** it SHALL be rejected with the finest servable cadence
