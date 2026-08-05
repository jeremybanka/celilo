## ADDED Requirements

### Requirement: Staging reclamation survives process death

A backup SHALL NOT depend on its own orderly exit to reclaim the temporary
staging directory it writes while assembling an envelope. Staging directories
whose owning process is no longer alive SHALL be reclaimed by a subsequent
backup pass, independently of how the previous process ended.

This is normative because the ordinary exit path is not reachable in the case
that matters. A staging directory holds a full uncompressed copy of the
module's captured state — for a forge, gigabytes — and the process assembling
it can be terminated by a signal it cannot intercept in time: a dispatcher
timeout, an out-of-memory kill, an operator interrupt, a host reboot. Cleanup
that runs only on normal or thrown exit is therefore absent in exactly the
situations that produce the largest orphans, and those orphans accumulate at
the frequency of the schedule until the filesystem is full.

Reclamation SHALL only remove staging whose owner is provably gone. A
directory belonging to a running backup SHALL be left untouched, so that
concurrent or long-running backups are never destroyed by the reclaiming pass.

#### Scenario: Orphaned staging is reclaimed by the next pass

- **WHEN** a backup process is terminated by a signal after writing staging
  and before completing
- **AND** a later scheduled backup pass runs
- **THEN** the terminated backup's staging directory SHALL be removed
- **AND** the space it occupied SHALL be returned to the filesystem

#### Scenario: Live staging is never reclaimed

- **WHEN** a backup is in progress and holds a staging directory
- **AND** another backup pass runs concurrently
- **THEN** the in-progress backup's staging directory SHALL be left intact

#### Scenario: Reclamation needs no operator action

- **WHEN** orphaned staging exists on the management server
- **THEN** it SHALL be reclaimed by celilo's own scheduled operation
- **AND** SHALL NOT require an operator to identify or delete it by hand

### Requirement: Scheduled backups declare a timeout budget for their work

A scheduled backup pass SHALL be granted an execution budget sized to the work
it performs, rather than inheriting a generic default. Capturing a module's
state involves snapshotting a database, archiving repositories and uploaded
data, and streaming the result across the network from the module's system;
for a forge this is gigabytes and takes minutes.

A budget shorter than the work SHALL NOT be treated as a transient failure to
retry: retrying a pass that is structurally unable to finish produces an
unbounded series of killed attempts, each stranding staging, and never
produces a backup.

#### Scenario: A multi-gigabyte module backup completes on schedule

- **WHEN** a scheduled backup pass runs for a module whose captured state is
  several gigabytes
- **THEN** the pass SHALL be allowed to run to completion
- **AND** SHALL produce a completed backup rather than being terminated
  mid-flight

#### Scenario: Exceeding the budget is reported, not silently retried

- **WHEN** a scheduled backup pass exceeds its execution budget
- **THEN** the outcome SHALL be recorded as a failure naming the budget
- **AND** SHALL be visible to the operator rather than only as a repeated
  in-progress record

### Requirement: A backup whose process dies is recorded as failed

A backup record SHALL NOT remain in an in-progress state after its owning
process has died. When a backup's process is no longer alive and the backup
recorded no outcome, the record SHALL be resolved to failed, with a reason
stating that the process ended without completing.

An in-progress record that outlives its process misreports the system: the
operator reading `celilo backup list` sees work apparently underway, and a
module whose every attempt dies appears to be backing up continuously while in
fact it has no usable backup at all. The drift audit's backup-staleness check
reads these records, so a permanently-pending record can also mask a module as
recently backed up when it is not.

#### Scenario: Killed backup does not linger as pending

- **WHEN** a backup's process is terminated without recording an outcome
- **AND** celilo next evaluates backup state
- **THEN** that backup's record SHALL be marked failed with a reason naming
  the abandonment
- **AND** SHALL NOT continue to appear as in progress

#### Scenario: Staleness is measured against real backups

- **WHEN** a module's only recent backup attempts died without completing
- **THEN** the module SHALL be reported as lacking a recent successful backup
- **AND** the abandoned attempts SHALL NOT satisfy its backup schedule
