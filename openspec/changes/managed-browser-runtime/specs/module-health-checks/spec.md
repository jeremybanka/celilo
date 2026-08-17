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

### Requirement: Health check artifacts are retained by run, and are not backed up

Artifacts SHALL be retained for a bounded number of recent runs per module and
older ones pruned. A monitor on a fifteen-minute cadence produces roughly ninety-six
runs a day; unbounded full-page images on a management host become a
disk-space alert.

Artifacts SHALL NOT be included in module backups. They are host-local
diagnostics for a recent failure, not state a restore needs.

#### Scenario: Artifact retention is exceeded

- **WHEN** a module accumulates more artifact sets than the retention limit
- **THEN** the oldest SHALL be pruned
- **AND** the most recent SHALL be retained

#### Scenario: A module is backed up

- **WHEN** a module with stored health-check artifacts is backed up
- **THEN** the artifacts SHALL NOT be included in the backup
