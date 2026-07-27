# Module Health Checks

## Purpose

Deployed modules need verification that they are actually working, separate from
whether deployment succeeded. A health check is a module hook that celilo runs on
demand to confirm a module's service is functioning, transitioning the module
between `INSTALLED` and `VERIFIED`. Health checks never gate deployment, so
slow-propagating conditions (DNS, certificates) cannot block an otherwise
successful deploy.

## Requirements

### Requirement: Health checks do not gate deployment

A module SHALL transition to `INSTALLED` after successful Terraform + Ansible
execution, independent of any health check. Health verification SHALL be a
separate, on-demand step. A slow-propagating condition SHALL NOT prevent a module
from reaching `INSTALLED`.

#### Scenario: Deploy completes but service not yet reachable

- **WHEN** a module's Terraform and Ansible complete successfully
- **THEN** the module SHALL become `INSTALLED` even if its service is not yet
  verifiable

### Requirement: Health checks are hooks, not declarative definitions

A module SHALL express its health check as a `health_check` hook in the manifest
(a script plus timeout), reusing the general hook execution system, rather than a
declarative set of fixed check types. The hook MAY perform any operation — SSH,
dig, API calls, capability functions.

#### Scenario: Manifest declares a health check

- **WHEN** a manifest declares a `health_check` hook with a script and timeout
- **THEN** `celilo module health` SHALL invoke that hook for the module

### Requirement: INSTALLED ↔ VERIFIED state transitions

celilo SHALL move a module between `INSTALLED` and `VERIFIED` based on health
check results: a passing check on an `INSTALLED` module transitions it to
`VERIFIED`; a failing check on a `VERIFIED` module transitions it back to
`INSTALLED`; a re-deploy returns the module to `INSTALLED` pending
re-verification.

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

### Requirement: Health check hook result contract

The `health_check` hook SHALL return a structured result with an overall `status`
of `healthy` / `degraded` / `unhealthy` and a list of individual checks, each with
a machine-readable `name`, a per-check `status` of `pass` / `warn` / `fail`, a
human-readable `message`, and optional `details`.

#### Scenario: Hook returns per-check items

- **WHEN** a health check hook completes
- **THEN** it SHALL return an overall status plus one item per check with
  `name`, `status`, and `message`

### Requirement: Status mapping to verification

celilo SHALL map hook results to state as follows: all checks `pass` → `healthy`;
any `warn` with no `fail` → `degraded`; any `fail` → `unhealthy`. A `healthy` OR
`degraded` result SHALL verify the module (`VERIFIED`); an `unhealthy` result SHALL
leave it `INSTALLED`. A warning (e.g. DNS propagation pending) is informational and
SHALL NOT block verification.

#### Scenario: Warnings but no failures

- **WHEN** a health check returns warnings but no failures (`degraded`)
- **THEN** the module SHALL still transition to `VERIFIED`

#### Scenario: Any failure blocks verification

- **WHEN** a health check returns at least one `fail` (`unhealthy`)
- **THEN** the module SHALL remain `INSTALLED`

### Requirement: Local execution with SSH for remote checks

Health check hooks SHALL run on the management machine like all hooks. When a check
needs to inspect remote infrastructure, the hook SHALL reach it (e.g. SSH, dig
against the service address) rather than requiring an agent on the target.

#### Scenario: Hook checks a remote service

- **WHEN** a health check needs the service status on a remote system
- **THEN** the hook SHALL run on the management machine and connect out to the
  remote system to perform the check

### Requirement: Health CLI command

celilo SHALL provide `celilo module health [module-id]` that checks all deployed
modules or a single named module, with `--json` for machine-readable output and
`--watch [--interval N]` to poll on an interval. Modules whose state changes SHALL
be reflected in the output.

#### Scenario: Check a single module

- **WHEN** the operator runs `celilo module health <id>`
- **THEN** celilo SHALL run that module's health check hook and display each
  check's result and the resulting module state

#### Scenario: Machine-readable output

- **WHEN** the operator runs `celilo module health --json`
- **THEN** celilo SHALL emit valid structured output of the check results

### Requirement: Modules without a health check hook

A module that declares no `health_check` hook SHALL be reported as "no health
check defined" and SHALL retain its current state rather than being marked
unhealthy.

#### Scenario: Module has no health check

- **WHEN** `celilo module health` runs over a module with no `health_check` hook
- **THEN** it SHALL show "no health check defined" and leave the module in its
  current state
