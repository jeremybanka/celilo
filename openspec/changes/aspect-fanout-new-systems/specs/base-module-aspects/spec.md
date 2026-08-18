## ADDED Requirements

### Requirement: Aspect application converges when a system is created

When a system joins a zone — whether celilo provisioned it during a module deploy or an
operator added it to the machine pool — celilo SHALL run every approved base-module
aspect whose `applicable_zones` includes that system's zone, scoped to that system. This
SHALL happen with no operator action and without redeploying the aspect's providing
module.

Eligibility SHALL be determined by `applicable_zones` and by operator approval alone. An
aspect's `triggers` list SHALL NOT gate this convergence: `triggers` declares which
provider-side events cause a fleet-wide fan-out, and a system joining a zone is a
framework event, not a provider event. An aspect with no approval, or with approval
explicitly refused, SHALL NOT run.

`api_only` systems SHALL be skipped here exactly as they are during fan-out.

#### Scenario: A system is provisioned after its aspects' providers deployed

- **WHEN** a module deploy provisions a system in a zone, and an aspect approved for that
  zone was fanned out before that system existed
- **THEN** celilo SHALL run that aspect on the new system during the same deploy
- **AND** the operator SHALL NOT have to redeploy the aspect's providing module

#### Scenario: A machine is added to a zone after its aspects' providers deployed

- **WHEN** an operator adds a machine to the pool in a zone covered by an approved aspect
- **THEN** celilo SHALL run that aspect on the machine
- **AND** a failure SHALL be reported as a warning naming the aspect and the converging
  command, and SHALL NOT undo the machine's addition

### Requirement: Inbound aspects apply before the new system's own configuration

Aspect convergence on a newly created system SHALL complete before the deploying module's
own Ansible and its `on_install` hook run against that system, and SHALL run only after
the system is confirmed reachable over SSH.

If an aspect fails on a system being created, celilo SHALL fail that deploy, naming the
aspect's providing module, the target host, and the underlying error. This is deliberately
stricter than the failure semantics of a provider-side fan-out, which converges forward
without failing the provider's deploy: an inbound aspect is a prerequisite of the system
being configured, and continuing would configure a host celilo knows is misconfigured. No
rollback SHALL occur — the system's records persist and a re-run of the module's deploy
retries.

#### Scenario: A module's playbook sees a fully configured host

- **WHEN** a module deploy provisions a system that an approved aspect applies to
- **THEN** the aspect SHALL have been applied before the module's playbook runs

#### Scenario: An inbound aspect fails

- **WHEN** an aspect fails on a system being created during a module deploy
- **THEN** the deploy SHALL fail, naming the aspect's providing module and the host
- **AND** celilo SHALL NOT roll back the system's records

### Requirement: Aspect application is recorded per system

celilo SHALL record, for each (aspect provider, target system) pair, the aspect role, the
approved scope it ran under, the trigger, when it last ran, whether it succeeded, and any
error. The record SHALL be written for both provider-side fan-out and system-creation
convergence.

`celilo system doctor` SHALL report any non-`api_only` system in an aspect's
`applicable_zones` that has no successful application record for that aspect, naming the
command that converges it. A system with a recorded failure SHALL be reported as a
failure; a system with no record at all SHALL be reported as unknown rather than as a
failure, because absence of a record does not distinguish "never applied" from "applied
before records existed".

#### Scenario: A system is missing an aspect its zone entitles it to

- **WHEN** `celilo system doctor` runs and a system in an applicable zone has no
  successful application record for an approved aspect
- **THEN** the doctor SHALL report it and name the command that converges it

#### Scenario: An aspect recorded a failure

- **WHEN** the last recorded application of an aspect to a system failed
- **THEN** the doctor SHALL report it as a failure with the recorded error
