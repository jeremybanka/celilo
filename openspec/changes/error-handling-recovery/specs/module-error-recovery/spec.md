## ADDED Requirements

### Requirement: Per-phase error states

The module lifecycle state machine SHALL define an error state for each failable
phase — `VALIDATION_FAILED`, `PREREQ_FAILED`, `GENERATING_FAILED`, and
`DEPLOYMENT_FAILED` — and SHALL record structured error context (error type,
message, and any captured tool state) on the installation when entering one.

#### Scenario: Deployment fails during Terraform apply

- **WHEN** `terraform apply` exits non-zero after creating some resources
- **THEN** the installation SHALL transition to `DEPLOYMENT_FAILED`
- **AND** the record SHALL carry the error type `terraform`, the error message, and the captured Terraform state

#### Scenario: Prerequisites unavailable

- **WHEN** a required capability has no installed provider at install time
- **THEN** the installation SHALL transition to `PREREQ_FAILED` with a message naming the missing capability

### Requirement: Recovery transitions from error states

From an error state the operator SHALL be able to retry the failed step,
reconfigure, abort, or mark the installation as manually fixed. Retry SHALL only
re-run a step that is safe to re-run for the current state.

#### Scenario: Retry after a fixed generation error

- **WHEN** an installation in `GENERATING_FAILED` is retried after the config is corrected
- **THEN** Celilo SHALL re-run generation and continue the lifecycle on success

#### Scenario: Mark as fixed after manual intervention

- **WHEN** the operator resolves a `DEPLOYMENT_FAILED` install by hand and marks it fixed
- **THEN** the installation SHALL transition to `INSTALLED`

### Requirement: Bounded retry for transient failures

Health checks and cross-module capability calls SHALL be retried within a bounded
budget before the installation is failed, so that services still starting up or
briefly-unavailable providers do not cause spurious failures.

#### Scenario: Health check converges within the timeout

- **WHEN** a health check fails initially but passes on a later attempt within the timeout
- **THEN** the installation SHALL proceed without entering an error state

#### Scenario: Health check never converges

- **WHEN** one or more health checks are still failing when the timeout elapses
- **THEN** the installation SHALL transition to `DEPLOYMENT_FAILED` naming the still-failing checks

#### Scenario: Capability call retried with backoff

- **WHEN** a cross-module capability call fails transiently
- **THEN** Celilo SHALL retry it with bounded exponential backoff before failing the install

### Requirement: Cleanup on failure instead of rollback

Recovery SHALL be cleanup-based, not rollback-based: cleaning up a failed
installation SHALL destroy its Terraform resources, delete its generated files
and its `module_config_data` / `secrets` rows, and return the installation to
`IMPORTED` so it can be reinstalled.

#### Scenario: Cleanup a failed installation

- **WHEN** the operator cleans up an installation in `DEPLOYMENT_FAILED`
- **THEN** Celilo SHALL destroy the module's Terraform resources, delete its generated dirs and DB rows, and set the state to `IMPORTED`
- **AND** a failure to destroy a resource SHALL be logged and SHALL NOT abort the remaining cleanup steps

### Requirement: Terraform run serialization

Concurrent Terraform runs SHALL be prevented via a file-based lock with a bounded
acquisition wait, so two Celilo operations cannot corrupt shared Terraform state.

#### Scenario: Second run blocks on the lock

- **WHEN** a Terraform run is in progress and another is requested
- **THEN** the second run SHALL wait for the lock and SHALL fail with a clear error if it cannot be acquired within the bounded wait
