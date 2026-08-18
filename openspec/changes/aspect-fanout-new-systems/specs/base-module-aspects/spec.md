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

### Requirement: Aspect coverage is verifiable against the systems themselves

celilo SHALL be able to report, for every deployed system, which approved base-module
aspects that system's zone entitles it to and whether each is currently applied.

The entitled set SHALL be derived from the same rows that determine fan-out — deployed
systems, their zones, and approved aspects' `applicable_zones` — and SHALL NOT be read
from a record of past application. Whether an aspect is applied SHALL be determined by
evaluating the aspect against the system without changing it, not by consulting a stored
claim that it once ran: a record of a past run is not evidence of present state.

Verification SHALL distinguish three outcomes: **applied**, **not applied**, and **not
measurable**. A system whose aspect role could not be fully evaluated — because the role
contains steps the evaluation cannot assess without performing them — SHALL be reported as
not measurable, naming that as the reason, and SHALL NOT be reported as applied. An
evaluation that assessed nothing SHALL NOT be indistinguishable from one that found
nothing to change.

Because this verification contacts every entitled system, it SHALL NOT run as part of a
default `celilo system doctor` pass; it SHALL be requested explicitly. When it reports a
system as missing an aspect, it SHALL name the command that converges it, and SHALL be
able to converge it directly.

A module that is paused SHALL NOT have its aspect applied to new systems, and its
entitled-but-unconverged systems SHALL still be reported, so that pausing a provider to
work around a failing aspect cannot silently become permanent.

#### Scenario: A system is missing an aspect its zone entitles it to

- **WHEN** aspect coverage is verified and an entitled system does not have an approved
  aspect applied
- **THEN** celilo SHALL report that system and aspect, and SHALL name the command that
  converges it

#### Scenario: An aspect role cannot be evaluated without being run

- **WHEN** coverage is verified for an aspect whose role contains steps that cannot be
  assessed without performing them
- **THEN** celilo SHALL report those systems as not measurable, with that as the stated
  reason
- **AND** SHALL NOT report them as applied

#### Scenario: Coverage is reported from live state, not from history

- **WHEN** an aspect was applied to a system and the system's configuration has since
  diverged
- **THEN** coverage verification SHALL report the system as missing that aspect
