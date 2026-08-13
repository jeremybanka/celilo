## Purpose

Defines how a per-module cadence or retention policy is proposed by a module
author, overridden by an operator, and resolved: the manifest is a suggestion,
the operator's stored override wins, and resolution happens at read time so a
corrected manifest still reaches every install that has not overridden it.

## ADDED Requirements

### Requirement: The manifest suggests a cadence; the operator's override decides

A module manifest MAY declare a backup cadence, a backup retention policy, and a
health-check cadence. Each declaration SHALL be treated as the author's
SUGGESTION for a fleet they have not seen, never as a rule.

An operator SHALL be able to set an override for any of these on any installed
module, whether or not the module's manifest declares the corresponding value. An
override SHALL take precedence over the manifest.

An override SHALL survive module update and module upgrade.

#### Scenario: Operator overrides a suggested cadence

- **WHEN** the operator sets a backup cadence of `hourly` on a module whose
  manifest suggests `daily`
- **THEN** the module SHALL be backed up hourly
- **AND** staleness SHALL be judged against the hourly cadence

#### Scenario: Operator sets a value the manifest never declared

- **WHEN** the operator sets a retention policy on a module whose manifest
  declares none
- **THEN** the override SHALL be accepted and take effect

#### Scenario: An override survives a module upgrade

- **GIVEN** a module with an operator override of `weekly` against a manifest
  suggesting `daily`
- **WHEN** the module is upgraded to a version whose manifest suggests `hourly`
- **THEN** the effective cadence SHALL remain `weekly`

### Requirement: Cadence resolves at read time

Every reader of a cadence or retention policy SHALL resolve it at the moment of
use as: the operator's override if one exists, otherwise the manifest's
suggestion, otherwise a documented default.

A resolved value SHALL NOT be materialised into storage at install, deploy, or
upgrade time. Seeding a value once and then never reconsulting the manifest makes
a corrected suggestion unable to reach an existing install, silently and with
nothing an operator can read to discover it.

All readers of a given cadence SHALL resolve it through one shared accessor. Two
readers disagreeing about a module's cadence can leave it alerted-on but never
acted on — an alert no operator action can clear.

#### Scenario: A corrected manifest reaches an un-overridden install

- **GIVEN** an installed module with no operator override
- **WHEN** the module is upgraded to a version whose manifest suggests a
  different cadence
- **THEN** the effective cadence SHALL become the new suggestion with no operator
  action

#### Scenario: The run path and the alert path agree

- **WHEN** a module's cadence is resolved to decide whether to act on it, and
  resolved again to decide whether to report it stale
- **THEN** both SHALL resolve to the same cadence
- **AND** both SHALL measure elapsed time from the same point in a prior run

### Requirement: An override can be removed

An operator SHALL be able to remove any override, returning the module to
whatever its manifest suggests.

Without removal, an operator who has once set a value can never return to
following the manifest, and corrected suggestions stop reaching them permanently
— which reintroduces the failure that read-time resolution exists to prevent, for
exactly the operators who engaged with the feature.

#### Scenario: Removing an override restores the suggestion

- **GIVEN** a module whose manifest suggests `daily` and which has an operator
  override of `weekly`
- **WHEN** the operator removes the override
- **THEN** the effective cadence SHALL be `daily`

#### Scenario: Removing an absent override is not an error

- **WHEN** the operator removes an override that was never set
- **THEN** the command SHALL report that no override was present
- **AND** SHALL NOT fail

### Requirement: One cadence type across every cadence

A cadence SHALL be expressible either as a named period (`hourly`, `daily`,
`weekly`, `monthly`) or as a duration of the form `<positive integer><m|h|d>`,
and SHALL normalise to a single internal representation. `manual` SHALL be a
distinct value meaning the operator has opted out.

Every cadence in the system SHALL accept the same set of spellings. A shared
namespace holding two unrelated formats is not one concept.

Manifests declaring a named period SHALL continue to validate unchanged.

#### Scenario: A named period and its equivalent duration behave identically

- **WHEN** one module's cadence is `daily` and another's is `24h`
- **THEN** both SHALL resolve to the same cadence

#### Scenario: A custom duration is accepted

- **WHEN** the operator sets a backup cadence of `6h`
- **THEN** the module SHALL be backed up every six hours
- **AND** staleness SHALL be judged against a six-hour cadence

#### Scenario: An unrecognised cadence is rejected

- **WHEN** the operator sets a cadence that is neither a named period, a
  well-formed duration, nor `manual`
- **THEN** the command SHALL fail naming the permitted forms
- **AND** SHALL NOT store a value

### Requirement: A cadence the scheduler cannot serve is rejected

A cadence finer than the tick of the sweep that would act on it SHALL be
rejected, naming the finest servable cadence. The limit SHALL be derived from
that sweep's tick rather than stated independently, so it remains correct when a
tick changes.

Accepting an unservable cadence would leave the operator believing they had
configured something that can silently never happen — the same failure as
coercing a typo to a permissive default.

#### Scenario: A cadence finer than the sweep tick is refused

- **WHEN** the operator sets a cadence shorter than the interval at which the
  relevant sweep runs
- **THEN** the command SHALL fail naming the finest servable cadence
- **AND** SHALL NOT store a value

#### Scenario: The limit follows the tick

- **GIVEN** a sweep whose tick becomes finer
- **WHEN** the operator sets a cadence that the new tick can serve but the old
  one could not
- **THEN** it SHALL be accepted with no further change

### Requirement: An invalid override is rejected, never coerced

An override value SHALL be validated when it is set. An invalid value SHALL be
refused with a message naming the permitted values and stating that it was
refused rather than coerced.

Readers of these values fail open toward the permissive default, so a coerced
typo would leave the operator believing a control was armed while nothing
changed. A control that fails open on a typo is worse than no control.

#### Scenario: A misspelled cadence is refused

- **WHEN** the operator sets a backup cadence of `dailyy`
- **THEN** the command SHALL fail naming the permitted values
- **AND** the module's effective cadence SHALL be unchanged

#### Scenario: A non-positive retention value is refused

- **WHEN** the operator sets a retention count of `0` or a negative number
- **THEN** the command SHALL fail
- **AND** no value SHALL be stored

### Requirement: Retention resolves per dimension and an unset dimension is unbounded

A retention policy has two independent dimensions: a maximum number of copies to
keep, and a maximum age. Each SHALL resolve independently as override, then
manifest suggestion, then unbounded.

An unset dimension SHALL be unbounded. It SHALL NOT fall back to a default
bound. A module that pruned nothing before an operator set one dimension MUST NOT
begin deleting backups along the other dimension as a side effect.

When both dimensions are unbounded, no backup SHALL be pruned.

#### Scenario: Setting one dimension does not arm the other

- **GIVEN** a module whose manifest declares no retention, and which therefore
  prunes nothing
- **WHEN** the operator sets a maximum copy count of 3
- **THEN** backups beyond the third SHALL be pruned
- **AND** no backup SHALL be pruned on account of its age

#### Scenario: An override bounds one dimension while the manifest bounds the other

- **GIVEN** a manifest declaring a maximum age of 30 days and a copy count of 7
- **WHEN** the operator overrides only the copy count to 3
- **THEN** the effective policy SHALL be 3 copies and 30 days

#### Scenario: No policy at all prunes nothing

- **WHEN** neither the manifest nor any override bounds either dimension
- **THEN** no backup SHALL be pruned

### Requirement: Opting out of backups suppresses staleness reporting

A backup cadence of `manual` SHALL mean the operator or author has opted out of
scheduled backups. A module opted out SHALL NOT be reported as missing a backup
or as having a stale one.

A module opted out of backups that is reported as lacking one produces a finding
no operator action can clear, because the action the finding asks for is the one
the operator declined.

#### Scenario: A module opted out and never backed up is not reported

- **GIVEN** a module whose effective cadence is `manual`
- **WHEN** it has never been backed up
- **THEN** no missing-backup finding SHALL be raised

#### Scenario: A module opted out with an old backup is not reported

- **GIVEN** a module whose effective cadence is `manual`
- **WHEN** its most recent backup is arbitrarily old
- **THEN** no staleness finding SHALL be raised

### Requirement: Backup staleness is judged by a formula over the effective cadence

The age at which a backup is reported stale SHALL be computed from the effective
cadence plus a grace allowance, for any cadence the cadence type can express.

A fixed table of thresholds cannot answer for a custom duration, and would leave
an operator who set one with either no staleness reporting or an arbitrary one.

#### Scenario: Staleness is reported after the cadence plus grace

- **GIVEN** a module with an effective cadence and a successful backup
- **WHEN** the backup's age exceeds that cadence plus its grace allowance
- **THEN** a staleness finding SHALL be raised naming the effective cadence

#### Scenario: A custom cadence has a defined threshold

- **GIVEN** a module whose effective cadence is a duration with no named
  equivalent
- **WHEN** its most recent backup ages past the computed threshold
- **THEN** a staleness finding SHALL be raised

#### Scenario: A never-backed-up module is reported regardless of cadence

- **GIVEN** a module eligible for backup whose cadence is not `manual`
- **WHEN** it has never been successfully backed up
- **THEN** a missing-backup finding SHALL be raised

### Requirement: Per-module policy is set through one operator surface

Setting, reading and removing any per-module policy — backup cadence, backup
retention, health-check cadence, and the existing upgrade controls — SHALL be
done through a single command family, whatever storage each value ultimately
uses. Every such operation SHALL be drivable headlessly and SHALL be reachable
through the MCP surface without a bespoke tool per key.

A per-module policy key SHALL be settable on any installed module regardless of
whether its manifest declares it. These keys describe how celilo TREATS a module,
not how the module configures itself; requiring an author to declare them would
make being manageable an opt-in the author must remember.

Operator surfaces targeting fleet-level checks, which have no module and no
manifest, SHALL refuse a module target and name the per-module command instead
of acting on it.

#### Scenario: A policy key is settable on a module that never declared it

- **WHEN** the operator sets a per-module policy key on a module whose manifest
  does not mention it
- **THEN** the value SHALL be accepted

#### Scenario: A fleet-level command refuses a module target

- **WHEN** an operator uses a fleet-level cadence command against a module
- **THEN** it SHALL fail naming the per-module command to use instead
- **AND** SHALL NOT change any cadence

### Requirement: Effective and suggested values are both visible

A module's status SHALL show, for every cadence and retention dimension, the
value in effect and whether it came from an operator override or from the
manifest. When an override is in effect, the manifest's suggestion SHALL also be
shown.

Showing only the stored override does not tell an operator what they changed it
from, and showing only the effective value does not tell them whether they set it.

#### Scenario: An overridden cadence shows both values

- **GIVEN** a module whose manifest suggests `daily` and which is overridden to
  `hourly`
- **WHEN** the operator views the module's status
- **THEN** it SHALL show `hourly` in effect
- **AND** SHALL show that the manifest suggests `daily`

#### Scenario: An un-overridden cadence identifies its source

- **GIVEN** a module with no override
- **WHEN** the operator views the module's status
- **THEN** it SHALL show the effective cadence
- **AND** SHALL identify it as coming from the manifest

#### Scenario: Absent retention is shown as unbounded

- **GIVEN** a module with no retention policy from either source
- **WHEN** the operator views the module's status
- **THEN** it SHALL show that no backups are pruned
