# alerting Specification

## Purpose
TBD - created by archiving change add-alerting. Update Purpose after archive.
## Requirements
### Requirement: Monitors schedule a check and route its failures

A monitor SHALL bind a thing to check, a cadence, a severity, and an escalation
policy. Two kinds SHALL be supported: `module_hook`, which runs a module's
`health_check` hook, and `builtin_check`, which runs one of celilo's own
system-audit checks independently of the others.

Each monitor SHALL declare the severity applied to its `fail` results and whether
alerts it raises may be suppressed. Monitors watching the alerting system itself
SHALL be marked unsuppressible, so that a cascading failure cannot silence the
component reporting it.

#### Scenario: A built-in check is scheduled independently

- **WHEN** a monitor of kind `builtin_check` targeting machine reachability is due
- **THEN** the system runs that audit check without running the other audit
  categories
- **AND** produces failing keys of the form `builtin:machines_reachable/machine:<hostname>`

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
one that declares no `health_check` hook, or that declares one but has no enabled
monitor scheduling it.

A module that has never been successfully checked is not a neutral absence of
information — it is unverified infrastructure, and it fails in exactly the way a
broken module does, only later and with less warning. Once checks are scheduled,
this state is durable rather than transient: a monitored module resolves to
healthy or failing within one interval, so anything still unobserved is
structurally blind, not merely new.

This check SHALL be cheap: it reads the module roster and the monitor set, and
SHALL NOT contact any remote system.

#### Scenario: A deployed module declares no health check hook

- **WHEN** a module is deployed whose manifest has no `health_check` hook
- **THEN** a finding SHALL identify it as unobservable

#### Scenario: A deployed module has a hook but no monitor

- **WHEN** a module declaring a `health_check` hook has no enabled monitor
- **THEN** a finding SHALL identify it as unmonitored

#### Scenario: A monitored module produces no coverage finding

- **WHEN** a module declaring a `health_check` hook has an enabled monitor
- **THEN** no coverage finding SHALL be raised for it, regardless of whether its
  checks currently pass

### Requirement: Stable, hierarchical alert keys

Every alert SHALL be identified by a stable key of the form
`<source>:<target>[/check:<name>]`. The key is derived from the monitor and the
check result; it is never operator-supplied.

A module SHALL have a module-level key (`module:<id>`) distinct from its
item-level keys (`module:<id>/check:<name>`). The module-level key means "the
check could not run at all" and is the target that machine- and zone-level
suppression acts upon.

#### Scenario: Two different problems on one module are two alerts

- **WHEN** a module's health check reports both `disk-space: fail` and
  `cert-validity: fail`
- **THEN** two alerts exist with distinct keys
- **AND** acknowledging one does not acknowledge the other

#### Scenario: The same problem across runs is one alert

- **WHEN** `module:caddy/check:disk-space` fails on three consecutive runs
- **THEN** exactly one alert exists for that key
- **AND** its `first_fired_at` reflects the first of the three runs

### Requirement: Grace window before first notification

An alert SHALL NOT notify anyone until a grace window has elapsed since it first
fired. The grace window allows ancestor alerts that fire moments later to
establish suppression before any notification is sent, and damps transient
failures.

#### Scenario: Transient failure never pages

- **WHEN** an alert fires and the next monitor run resolves it before the grace
  window elapses
- **THEN** no notification is sent for that alert

#### Scenario: Ancestor arrives during the grace window

- **WHEN** a module alert fires and a machine-unreachable alert for that module's
  system fires four seconds later
- **AND** both occur within the module alert's grace window
- **THEN** the module alert is suppressed and never notifies

### Requirement: Resolution by set difference on successful runs

When a monitor run succeeds, the system SHALL resolve every alert whose key was
present in the previous failing set and is absent from the current one.

Modules report the current state of the world and have no way to signal
resolution; requiring them to remember prior reports would be unreliable, so
resolution is computed centrally.

#### Scenario: A problem is fixed

- **WHEN** a successful run's failing set omits a key that a previous successful
  run contained
- **THEN** that alert transitions to `resolved`
- **AND** everyone who was notified about it receives an all-clear

#### Scenario: A check item is renamed by a module upgrade

- **WHEN** a module upgrade renames a check item from `disk-space` to
  `disk-usage`
- **THEN** the alert keyed on `disk-space` resolves because its key is absent
- **AND** a new alert keyed on `disk-usage` fires
- **AND** no alert remains firing for a key the module no longer reports

#### Scenario: A monitor is deleted

- **WHEN** a monitor is deleted, including as a consequence of uninstalling its
  module
- **THEN** all alerts raised by that monitor are resolved

### Requirement: Failed runs resolve nothing

When a monitor run fails to execute, the system SHALL leave every existing
item-level alert for that monitor unchanged and SHALL raise the monitor's
module-level alert.

A failed run produces an empty failing set for reasons that carry no information
about the underlying checks. Applying set-difference resolution to it would emit
a false all-clear at the moment a system becomes unreachable — reporting
improvement precisely when the situation worsened — and would raise nothing in
its place.

#### Scenario: Machine goes offline while an alert is firing

- **GIVEN** `module:caddy/check:disk-space` is firing
- **WHEN** the next run fails because the target system is unreachable
- **THEN** `module:caddy/check:disk-space` remains firing and unchanged
- **AND** no all-clear is sent for it
- **AND** `module:caddy` fires with the execution error

#### Scenario: System returns and the problem persists

- **GIVEN** item-level alerts were frozen by a failed run
- **WHEN** a later run succeeds and still reports those items failing
- **THEN** the frozen alerts remain firing
- **AND** `module:caddy` resolves

#### Scenario: System returns and the problem is gone

- **GIVEN** item-level alerts were frozen by a failed run
- **WHEN** a later run succeeds and omits those keys
- **THEN** those alerts resolve normally by set difference

### Requirement: Severity derives from item status

The system SHALL map a check item's status to alert severity: `fail` yields the
monitor's configured severity and is pageable; `warn` yields `warning` and SHALL
NOT invoke an escalation policy; `pass` yields no alert.

Warning-level alerts are ordinary alerts in every other respect — they resolve by
set difference and are retained on the same horizon as pageable alerts.

#### Scenario: A warning is recorded but does not page

- **WHEN** a check item returns `warn`
- **THEN** an alert exists with severity `warning` and is listed
- **AND** no notification is sent and no escalation policy runs

#### Scenario: A warning resolves

- **WHEN** a key that produced a `warning` alert is absent from a later
  successful run
- **THEN** the warning alert resolves on the same rule as a pageable alert

### Requirement: Suppression derived from deployment topology

The system SHALL suppress an alert when another alert is firing whose target is
an ancestor of it in the deployment topology
(`zone → system → module → check-item`). Suppression edges are derived from
recorded state and SHALL NOT require operator configuration.

Suppressed alerts SHALL still be recorded and listed, so the full blast radius is
visible, but SHALL NOT notify and SHALL NOT escalate.

#### Scenario: One machine hosts several modules

- **GIVEN** six modules are deployed to one machine
- **WHEN** the machine-unreachable alert for that machine fires
- **THEN** alerts for all six modules and their check items are suppressed
- **AND** exactly one notification is sent, for the machine

#### Scenario: Module-level alert suppresses its own items

- **WHEN** `module:caddy` fires because its health check could not run
- **THEN** all `module:caddy/check:*` alerts are suppressed

#### Scenario: Unrelated failures are not suppressed

- **GIVEN** a machine-unreachable alert is firing for machine A
- **WHEN** a module deployed on machine B raises an alert
- **THEN** that alert is not suppressed and notifies normally

#### Scenario: Suppressed alerts remain visible

- **WHEN** the operator lists alerts while suppression is active
- **THEN** suppressed alerts appear with their suppressing alert identified

### Requirement: Zone suppression derived from capability providers

The system SHALL suppress alerts whose target sits in a zone when a firing alert
targets a module that provides a zone-scoped capability declaring that zone.

A module's alert SHALL NOT suppress itself or its own check items through this
edge, and this edge SHALL NOT suppress a monitor marked unsuppressible.

#### Scenario: Internal resolver is down

- **GIVEN** a module provides the `dns_internal` capability scoped to a zone
- **WHEN** that module's alert is firing
- **THEN** alerts for other modules in that zone are suppressed
- **AND** one notification is sent, for the resolver

#### Scenario: Provider does not suppress itself

- **GIVEN** a module provides a zone-scoped capability for the zone it is
  deployed in
- **WHEN** that module's own alert fires
- **THEN** that alert is not suppressed by its own zone edge and notifies

### Requirement: Deploy windows suppress affected modules

An in-flight deploy SHALL suppress alerts for the modules it touches, using the
same suppression mechanism with a time-boxed source rather than an alert.

#### Scenario: Deploy in progress

- **WHEN** a module is being deployed and its health check fails mid-deploy
- **THEN** the resulting alert is suppressed for the duration of the deploy
- **AND** no notification is sent

#### Scenario: Deploy completes leaving a real problem

- **WHEN** a deploy completes and the module's next successful run still reports
  a failure
- **THEN** the alert notifies

### Requirement: Self-monitors are never suppressed

Alerts raised by monitors marked unsuppressible SHALL NOT be suppressed by any
ancestor or deploy window. A cascading failure must not silence the component
reporting it.

#### Scenario: Bus health fails during a broad outage

- **GIVEN** a machine-unreachable alert is firing
- **WHEN** an unsuppressible monitor raises an alert
- **THEN** that alert notifies regardless of any ancestor

### Requirement: Acknowledgement, suppression, and silence are distinct

The system SHALL track acknowledgement, suppression, and silence separately.
Acknowledgement records that a person has taken ownership and stops escalation
while the alert remains firing. Suppression is derived and prevents notification.
Silence is a deliberate, expiring, audited operator action.

#### Scenario: Acknowledgement stops escalation

- **WHEN** a person acknowledges a firing alert
- **THEN** no further escalation steps run for that alert
- **AND** the alert remains in a firing state until it resolves

#### Scenario: Acknowledgement is attributed

- **WHEN** an alert is acknowledged
- **THEN** the acknowledging person and time are recorded

#### Scenario: Acknowledgement by a secondary is broadcast

- **WHEN** a person reached at a later escalation step acknowledges an alert
- **THEN** everyone already notified about that alert is told who acknowledged it

#### Scenario: Silence expires

- **WHEN** an operator silences an alert until a given time
- **THEN** no notification is sent before that time
- **AND** the alert notifies again after it, if still firing

### Requirement: Escalation advances on a five-minute sweep

Escalation SHALL be driven by a recurring sweep on the existing five-minute
timer. The sweep SHALL re-evaluate the alert's current state before acting and
SHALL NOT notify for an alert that has resolved, been acknowledged, been
silenced, or become suppressed since the step was scheduled.

Escalation timing is therefore accurate to within the sweep interval. No new
scheduling primitive is introduced.

#### Scenario: Alert self-resolves before its next step

- **GIVEN** an alert is firing with a second escalation step due in ten minutes
- **WHEN** the alert resolves after four minutes
- **THEN** the second step never runs and nobody further is notified

#### Scenario: Alert remains unacknowledged

- **GIVEN** an escalation policy whose second step is due after ten minutes
- **WHEN** the alert is still firing and unacknowledged when that step comes due
- **THEN** the route named by the second step is notified

### Requirement: An alert's escalation policy is resolved at notify time

The escalation policy an alert uses SHALL be read from its monitor on every
sweep. The system SHALL NOT bind a policy to an alert when the alert is created.

Assigning, changing, or removing a monitor's escalation policy SHALL therefore
take effect on the monitor's alerts that are ALREADY live, at the next sweep,
with no operator action beyond the assignment.

This is deliberate rather than incidental. An operator reaches for
`escalation-policy assign` precisely because something is already firing and
reaching nobody; a policy that applied only to alerts created afterwards would
be a no-op for the one alert they are trying to route. The alert's own PROGRESS
through the chain — its current step and when the next one falls due — remains
on the alert and SHALL NOT be reset by a policy change.

#### Scenario: Policy assigned to a monitor whose alert is already firing

- **GIVEN** a live alert whose monitor has no escalation policy, reaching nobody
- **WHEN** an escalation policy is assigned to that monitor
- **THEN** the next sweep escalates the existing alert through that policy,
  without the alert having to resolve and re-fire first

### Requirement: The sweep names the live alerts that can reach nobody

When a sweep finds live alerts whose monitor has no escalation policy, its
report SHALL identify each one by alert key and by the monitor that owns it, and
SHALL name that monitor in the remedy it offers.

A bare count is insufficient: an operator told only that "1 live alert has no
escalation policy" cannot tell which of their alerts is unrouted, and no other
command exposes it. `celilo monitor list` SHALL show each monitor's policy, and
`celilo alerts list --json` SHALL include each alert's monitor and the policy it
currently resolves to.

#### Scenario: Operator is told which alert is unrouted

- **GIVEN** two live alerts, one of whose monitors has no escalation policy
- **WHEN** the sweep reports
- **THEN** it names the unrouted alert's key and its monitor, and the assign
  command it prints names that monitor rather than a placeholder

### Requirement: Un-suppression restarts the clock and awaits confirmation

When an alert ceases to be suppressed, the system SHALL NOT notify immediately.
It SHALL wait for the next successful monitor run: if the alert is still firing,
notification proceeds; if it resolved, the alert closes without notification.

The escalation clock SHALL be recomputed from the moment of un-suppression, not
from when the alert first fired.

#### Scenario: Machine returns and its modules recover with it

- **GIVEN** six module alerts were suppressed by a machine-unreachable alert
- **WHEN** the machine returns and the next successful run reports all modules
  healthy
- **THEN** those alerts resolve without ever notifying

#### Scenario: Machine returns and a real problem persists

- **WHEN** the machine returns and the next successful run still reports a module
  failing
- **THEN** that alert notifies

#### Scenario: Long suppression does not skip escalation steps

- **GIVEN** an alert was suppressed for forty minutes under a policy whose steps
  are at 0, 10, and 30 minutes
- **WHEN** the alert is un-suppressed and confirmed still firing
- **THEN** escalation begins from the first step, timed from un-suppression
- **AND** later steps are not fired immediately

### Requirement: Resolution notifies everyone who was notified

When an alert resolves, the system SHALL send an all-clear to every route that
received a notification about it.

#### Scenario: Secondary receives the all-clear

- **GIVEN** an alert escalated to a second route before being resolved
- **WHEN** the alert resolves
- **THEN** both the first and second routes receive an all-clear

#### Scenario: Suppressed alert resolves quietly

- **GIVEN** an alert was suppressed and never notified anyone
- **WHEN** it resolves
- **THEN** no all-clear is sent

### Requirement: Alerts are listable from the CLI

The system SHALL provide a command that lists alerts as a plain table, showing
key, state, severity, age, acknowledger, and suppressing alert where applicable.

#### Scenario: Operator inspects current alerts

- **WHEN** the operator runs the alert listing command
- **THEN** firing, acknowledged, and suppressed alerts are shown in a table
- **AND** suppressed rows identify what is suppressing them

