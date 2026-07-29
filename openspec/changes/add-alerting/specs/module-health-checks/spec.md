## ADDED Requirements

### Requirement: Scheduled health checks

A module's `health_check` hook SHALL be runnable on a recurring schedule without
operator interaction, in addition to the existing on-demand invocation. The
module manifest MAY declare `hooks.health_check.interval` as the author's
SUGGESTED cadence; the operator's monitor is the effective schedule and SHALL
take precedence, surviving module upgrades.

Declaring an interval is hook metadata, not a declarative check definition — it
says how often to run the author's script, never what the script must check.

#### Scenario: Module suggests an interval and no override exists

- **WHEN** a module declaring `hooks.health_check.interval: 15m` is deployed
- **THEN** a monitor SHALL be created for that module at a 15-minute cadence
- **AND** the hook SHALL run unattended on that cadence

#### Scenario: Operator overrides the suggested interval

- **WHEN** the operator sets a monitor's cadence to 1h for a module whose
  manifest suggests 15m
- **THEN** the hook SHALL run hourly
- **AND** a later module upgrade changing the suggested interval SHALL NOT alter
  the operator's setting

#### Scenario: Module declares no interval

- **WHEN** a module is deployed whose manifest omits
  `hooks.health_check.interval`
- **THEN** no monitor SHALL be created automatically
- **AND** the operator MAY create one manually

#### Scenario: Interval below the sweep floor is rejected

- **WHEN** a manifest declares a `health_check` interval shorter than the monitor
  sweep interval
- **THEN** manifest validation SHALL reject it with the minimum permitted value

### Requirement: A check run reports the complete set of failing keys

A health check run SHALL yield the complete set of currently-failing check keys,
not a description of what changed since the last run. Determining which failures
are new and which have cleared SHALL be the framework's responsibility, never the
module's.

A module reports only what is wrong at the moment it looks. Requiring it to
remember what it previously reported — across restarts, redeploys, and version
upgrades — would be unreliable in a way that manifests as alerts that never clear.

#### Scenario: Run reports several failing items

- **WHEN** a `health_check` returns `disk-space: fail`, `upstream-reachable: fail`,
  and `cert-validity: pass`
- **THEN** the failing set SHALL contain keys for `disk-space` and
  `upstream-reachable` only

#### Scenario: Run reports nothing failing

- **WHEN** a `health_check` returns `status: healthy` with every item passing
- **THEN** the failing set SHALL be empty
- **AND** the run SHALL be recorded as successful

### Requirement: A run that could not execute reports nothing about the checks

The framework SHALL distinguish a run that executed and found nothing wrong from
a run that could not execute at all. Both yield an empty failing set, and
conflating them causes the system to report recovery at the moment a system
becomes unreachable.

A run whose outcome is an execution error — SSH failure, hook exception, timeout
— SHALL be recorded as failed, and SHALL NOT be treated as evidence about any
individual check.

#### Scenario: SSH to the target system times out

- **WHEN** a health check cannot connect to its target system
- **THEN** the run SHALL be recorded as failed with the connection error
- **AND** its empty result SHALL NOT be interpreted as "nothing is wrong"

#### Scenario: Hook raises an exception

- **WHEN** a `health_check` hook raises an unhandled error
- **THEN** the run SHALL be recorded as failed
- **AND** the error message SHALL be retained for display

### Requirement: Observed health is surfaced alongside lifecycle state

`celilo module list` SHALL show each module's currently observed health as a
column distinct from its lifecycle state, derived from live alert state rather
than from the module's state field.

Lifecycle state cannot express what an operator needs here. It has two relevant
values, while the conditions worth acting on are at least four: healthy, failing,
suppressed by an ancestor failure, and never observed at all. Overloading a
two-valued enum to carry that would lose the distinctions and would duplicate the
flap-damping the alert lifecycle already implements.

The column SHALL distinguish at minimum: healthy; failing (with the count of
firing alerts); suppressed; and not observed — the last covering both a module
with no `health_check` hook and one with no enabled monitor.

#### Scenario: A healthy monitored module

- **WHEN** a module has an enabled monitor and no firing alerts
- **THEN** its health SHALL read as healthy

#### Scenario: A module with firing alerts

- **WHEN** a module has one or more firing, unsuppressed alerts
- **THEN** its health SHALL indicate failure and how many alerts are firing

#### Scenario: A module suppressed by an ancestor

- **WHEN** a module's alerts are suppressed because its host is unreachable
- **THEN** its health SHALL read as suppressed rather than healthy or failing

#### Scenario: A module that has never been observed

- **WHEN** a deployed module has no enabled monitor, or declares no
  `health_check` hook
- **THEN** its health SHALL read as not observed
- **AND** SHALL NOT read as healthy

## MODIFIED Requirements

### Requirement: INSTALLED ↔ VERIFIED state transitions

celilo SHALL move a module between `INSTALLED` and `VERIFIED` based on health
check results: a passing check on an `INSTALLED` module transitions it to
`VERIFIED`; a failing check on a `VERIFIED` module transitions it back to
`INSTALLED`; a re-deploy returns the module to `INSTALLED` pending
re-verification.

These transitions SHALL be driven only by an operator-invoked health check.
A scheduled run SHALL NOT transition module state.

`VERIFIED` asserts that a check was deliberately run and passed. Letting a
recurring unattended check drive it would silently change what the state means
and would churn it on every transient failure — damping that the alert lifecycle
already provides and that module state does not. Continuously observed health is
reported through the health column and alerts instead.

#### Scenario: Passing check verifies the module

- **WHEN** `celilo module health <id>` passes on an `INSTALLED` module
- **THEN** the module state SHALL become `VERIFIED`

#### Scenario: Failing check un-verifies the module

- **WHEN** `celilo module health <id>` fails on a `VERIFIED` module
- **THEN** the module state SHALL return to `INSTALLED`

#### Scenario: Re-deploy resets verification

- **WHEN** a module is re-deployed
- **THEN** the module state SHALL return to `INSTALLED` and require
  re-verification

#### Scenario: A scheduled run does not change module state

- **WHEN** a scheduled health check fails on a `VERIFIED` module
- **THEN** the module state SHALL remain `VERIFIED`
- **AND** the failure SHALL be reported as an alert and in the health column

### Requirement: Local execution with SSH for remote checks

Health check hooks SHALL run on the management machine like all hooks. When a check
needs to inspect remote infrastructure, the hook SHALL reach it (e.g. SSH, dig
against the service address) rather than requiring an agent on the target.

When run on a schedule rather than on demand, execution SHALL additionally be
bounded: a per-run timeout SHALL apply, the number of concurrent runs SHALL be
capped, and checks SHALL run without interactive progress rendering. Unattended
checks reach remote systems over the network on a recurring basis, so a hung hook
must not be able to starve other monitors or the event-bus dispatcher.

#### Scenario: Hook checks a remote service

- **WHEN** a health check needs the service status on a remote system
- **THEN** the hook SHALL run on the management machine and connect out to the
  remote system to perform the check

#### Scenario: A scheduled hook hangs

- **WHEN** a scheduled health check exceeds its per-run timeout
- **THEN** the run SHALL be terminated and recorded as failed
- **AND** other due checks SHALL continue to run

#### Scenario: More checks are due than the concurrency cap

- **WHEN** more monitors are due simultaneously than the configured cap
- **THEN** the system SHALL run up to the cap concurrently and queue the rest
- **AND** no due check SHALL be skipped

#### Scenario: Scheduled execution renders no interactive output

- **WHEN** a health check runs on its schedule
- **THEN** it SHALL execute without a TTY-oriented progress display
