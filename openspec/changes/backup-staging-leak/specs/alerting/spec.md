## ADDED Requirements

### Requirement: Filesystem exhaustion is a schedulable built-in check

A `disk_space` built-in check SHALL be available to monitors, reporting
filesystem usage for every system celilo manages. It SHALL raise a finding when
a system's root filesystem crosses a usage threshold, so that a filling disk
alerts before it is full.

Exhaustion SHALL be reported early enough to be acted on. A check that only
fires once a filesystem is full reports an outage rather than preventing one;
the threshold SHALL leave room for an operator to intervene.

Findings SHALL be subject-scoped per system, so that one filling host does not
resolve or mask another's, and so an alert names the host to act on.

#### Scenario: A filling filesystem raises an alert

- **WHEN** a `disk_space` monitor is due
- **AND** a system's root filesystem usage is above the alerting threshold
- **THEN** the check SHALL produce a failing key naming that system
- **AND** the alert SHALL report the observed usage

#### Scenario: A healthy filesystem raises nothing

- **WHEN** a `disk_space` monitor is due
- **AND** every system's root filesystem is below the threshold
- **THEN** the check SHALL report no findings
- **AND** any previously firing disk alert SHALL resolve

#### Scenario: Each system is reported separately

- **WHEN** one system is above the threshold and another is below it
- **THEN** only the system above the threshold SHALL have a firing alert
- **AND** the alert key SHALL identify which system it is

### Requirement: The management server is covered by the disk check

The `disk_space` check SHALL report on the management server itself, not only
on remote systems.

This is normative because the existing reachability probe deliberately reports
the local management box healthy without probing it: celilo runs there as an
unprivileged user with no SSH key for itself, so a self-probe fails on a
perfectly healthy host. That exemption is correct for reachability — if the
management box were unreachable, the checking code would not be running — but
it is wrong for disk. The management server is where celilo stages backups,
caches modules, and writes logs, and is therefore the host most likely to fill.
A disk check that inherited the reachability exemption would omit the one
machine the check exists to protect.

Observation of the management server's own filesystem SHALL NOT depend on being
able to reach it over the network.

#### Scenario: The management server's own disk is observed

- **WHEN** a `disk_space` monitor runs on the management server
- **THEN** the management server's root filesystem SHALL be included in the
  results
- **AND** SHALL NOT be reported healthy without being measured

#### Scenario: A filling management server alerts

- **WHEN** the management server's root filesystem crosses the threshold
- **THEN** an alert SHALL be raised naming the management server
- **AND** it SHALL follow the same notification and escalation path as any
  other system's disk alert

#### Scenario: Remote unreachability does not hide local usage

- **GIVEN** one or more remote systems cannot be reached
- **WHEN** a `disk_space` monitor runs
- **THEN** the management server's own usage SHALL still be reported
- **AND** the unreachable systems SHALL be reported as unmeasured rather than
  as healthy
