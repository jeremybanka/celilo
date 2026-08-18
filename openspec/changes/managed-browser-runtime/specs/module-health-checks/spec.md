## ADDED Requirements

### Requirement: Failure artifacts written by a health check reach the operator

A health check hook is given a per-module artifact directory. Files a hook writes
there during a run SHALL be collected by the framework and carried on the run's
result, so that an operator reading an alert can reach them without re-running
the check.

ALL files written during the run SHALL be collected, not only the most recent
image. A screenshot without the page content and the observed requests is a
fraction of a post-mortem.

The scheduled path SHALL carry artifacts, not only the on-demand path. The
scheduled path is the one that runs unattended, is the one an operator is not
watching, and is therefore the one where a discarded artifact costs the most.

#### Scenario: A scheduled check fails and writes artifacts

- **WHEN** a health check running on its schedule writes a screenshot, the page
  content and a request log to its artifact directory, then reports a failing item
- **THEN** the paths to all three SHALL appear on the run's result
- **AND** SHALL be reachable from the resulting alert

#### Scenario: A check writes nothing

- **WHEN** a health check completes without writing to its artifact directory
- **THEN** the result SHALL carry no artifact paths
- **AND** the run SHALL be unaffected

### Requirement: Health check artifacts are retained by age, and are not backed up

Each run's artifacts SHALL be kept separate from other runs' without the check
having to vary its filenames.

Artifacts SHALL be retained for a bounded PERIOD, with a size ceiling as a
backstop, and older ones pruned. Retention SHALL NOT be by run count. For a
persistent failure the earliest artifacts carry the original cause and later ones
merely repeat it, so a count-based rule discards the informative set first — and
at a fifteen-minute cadence a handful of runs is little more than an hour, while
the operator typically reads the alert much later. A monitor on that cadence
produces roughly ninety-six runs a day, so unbounded full-page images on a
management host become a disk-space alert; the ceiling exists for that.

Artifacts SHALL NOT be included in module backups. They are host-local
diagnostics for a recent failure, not state a restore needs.

#### Scenario: A failure persists across many runs

- **WHEN** a check fails repeatedly over a period shorter than the retention window
- **THEN** the artifacts from the FIRST failing run SHALL still be present
- **AND** the most recent SHALL also be present

#### Scenario: Artifacts age out

- **WHEN** artifacts are older than the retention period
- **THEN** they SHALL be pruned

#### Scenario: Artifacts exceed the size ceiling

- **WHEN** a module's retained artifacts exceed the size ceiling
- **THEN** the oldest SHALL be pruned until they do not

#### Scenario: A module is backed up

- **WHEN** a module with stored health-check artifacts is backed up
- **THEN** the artifacts SHALL NOT be included in the backup
