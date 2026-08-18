# Base-Module Aspects

## Purpose

A base-module aspect is a small bundle of fleet-configuration code that a module
carries in addition to its primary deployment, and that celilo applies to OTHER
systems in specified zones to make them use the module's service (e.g. point every
system at the internal DNS resolver, the NTP server, or the log collector).
Baseline concerns live in the module that owns the underlying service — there is
no standalone "celilo-base" module — and the operator consents to an aspect's
scope once, at module-import time.

## Requirements

### Requirement: Modules declare base-module aspects in the manifest

A module manifest MAY carry an optional `base_module_aspect` block declaring the
Ansible role to run on other systems, the set of `applicable_zones` the aspect
fans out to, and the `triggers` that cause fan-out. A module without this block
SHALL behave exactly as before. The zones a module's aspect touches are a property
of the module, not an operator policy decision.

#### Scenario: Aspect block is present

- **WHEN** a manifest declares `base_module_aspect` with `ansible_role`,
  `applicable_zones`, and `triggers`
- **THEN** celilo SHALL treat that role as fleet-configuration to apply to every
  non-appliance system in the declared zones when a trigger fires

#### Scenario: No aspect block

- **WHEN** a manifest omits `base_module_aspect`
- **THEN** the module SHALL deploy and behave with no fleet-configuration fan-out

### Requirement: The management system is part of the fleet

When aspects fan out, the celilo-mgmt system SHALL be treated as an ordinary
system in its zone (`secure`). Any aspect whose `applicable_zones` includes the
management system's zone SHALL apply to it. There SHALL be no "management is
special" branch in the aspect runner.

#### Scenario: An aspect targets the management zone

- **WHEN** an approved aspect declares `applicable_zones` including `secure`
- **AND** the management system is in the `secure` zone
- **THEN** the aspect SHALL run on the management system like any other system in
  that zone

### Requirement: Import-time approval is consent, not per-deploy opt-in

celilo SHALL prompt the operator to approve a module's base-module aspect once, at
`module import`, showing the role, target zones, and triggers. There SHALL be no
per-deploy opt-in or per-zone selection. Approval SHALL be recorded in the celilo
DB alongside the import. A non-interactive `--accept-aspects` flag SHALL skip the
prompt. There SHALL be no global "approve everything forever" — each module's
aspect is approved at its own import.

#### Scenario: Interactive import of a module with an aspect

- **WHEN** an operator imports a module that declares a base-module aspect
- **THEN** celilo SHALL display the aspect's role, target zones, and triggers and
  require approval before recording the import
- **AND** **WHEN** `--accept-aspects` is passed
- **THEN** the aspect SHALL be approved without a prompt

### Requirement: Per-zone awareness inside the aspect

The framework SHALL pass the target system's zone to the aspect's Ansible role as
a `target_zone` fact so the role can branch per zone. The framework SHALL NOT
formalize a skip-self mechanism; an aspect that needs to skip particular systems
SHALL use its own `when:` guards over capability data or inventory facts.

#### Scenario: Role branches on zone

- **WHEN** an aspect role runs on a target system
- **THEN** it SHALL receive `target_zone` set to that system's zone and MAY branch
  its tasks on it

### Requirement: Fan-out triggers are module-declared and fire all relevant aspects

A module's manifest SHALL declare which trigger events cause its aspect to fan
out. A fleet-deployment event SHALL NOT be scoped to the module that caused it:
when a trigger fires for a system or zone, EVERY approved aspect whose
`applicable_zones` covers that zone SHALL run, so a system is fully configured in
a single pass. The framework SHALL own this orchestration so modules do not
coordinate with each other.

The declared trigger vocabulary includes: `on_install` (after the primary deploy
successfully completes), `on_new_system_in_zone` (a system joins a target zone),
`on_aspect_change` (the aspect role content changed in an upgrade),
`on_module_config_change` (relevant primary-module config changed), and
`on_capability_data_change` (a capability data field the aspect consumes changed
upstream).

#### Scenario: A new system joins a target zone

- **WHEN** a system is added to a zone
- **THEN** every approved aspect whose `applicable_zones` includes that zone SHALL
  run on the new system in a single fleet-deployment pass

#### Scenario: Primary deploy fails midway

- **WHEN** a module's primary deployment fails before completing
- **THEN** the `on_install` trigger SHALL NOT fire, so the fleet does not drift
  toward an inconsistent state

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

### Requirement: Operator fleet command surface

celilo SHALL provide a `fleet` command surface for interacting with aspect
deployments: `fleet list` (every approved aspect, its zones and triggers),
`fleet status` (per system, which aspects last applied, when, and the result),
`fleet redeploy` (force a re-run of every approved aspect across the fleet), and
`fleet redeploy <module>` (re-run only the named module's aspect).

#### Scenario: Operator forces a fleet re-run

- **WHEN** the operator runs `celilo fleet redeploy`
- **THEN** every approved aspect SHALL be re-run across the fleet, idempotently

### Requirement: Partial fan-out failure converges forward

If an aspect succeeds on some systems and fails on another, celilo SHALL record
the deploy as failed with a clear per-system message, SHALL NOT retry, and SHALL
NOT roll back the systems that succeeded. Aspects are idempotent by contract; a
re-run via `celilo fleet redeploy <module>` is the operator's call. A fleet-failure
record SHALL persist so later events can surface it.

#### Scenario: Aspect fails on one of several systems

- **WHEN** an aspect runs on multiple systems and fails on one
- **THEN** the systems that succeeded SHALL keep their new config
- **AND** celilo SHALL record the deploy as failed and SHALL NOT automatically
  retry or roll back

### Requirement: Proxmox reconciliation writes both running and persisted config

For settings an aspect manages that overlap with Proxmox-owned LXC config (DNS
resolver being the key example), the aspect SHALL write the running config on the
target LXC via Ansible for immediate effect AND update the Proxmox terraform
config so the value persists across re-provisioning. For machine-pool systems (no
Proxmox), only the Ansible write applies.

#### Scenario: Aspect changes an LXC's resolver

- **WHEN** an aspect sets the DNS resolver on a Proxmox-provisioned LXC
- **THEN** the aspect SHALL write `/etc/resolv.conf` via Ansible for immediate
  effect
- **AND** SHALL update the LXC's Proxmox terraform `nameserver` value so it
  survives re-provisioning

### Requirement: No bootstrap cycle by construction

An aspect that targets all zones including `internal` (e.g. the DNS-server module)
SHALL run on every system in those zones including the providing server itself,
with no framework-level special case. Pointing a DNS server at its own resolver
address SHALL be benign (the local resolver query lands on the same process).

#### Scenario: DNS aspect runs on its own server

- **WHEN** the DNS module's aspect fans out to a zone that contains the DNS server
  itself
- **THEN** the aspect SHALL apply to that server with no loop and no special-case
  branch

### Requirement: Aspect upgrade, re-approval, and backup

An aspect SHALL share the primary deployment's lifecycle. `module upgrade` SHALL
update both the primary and the aspect role, and a version whose aspect content
changed SHALL fire `on_aspect_change`. A version upgrade that changes the aspect's
`applicable_zones` or `triggers` (its scope) SHALL block the upgrade until the
operator re-approves; aspect content changes alone SHALL NOT re-prompt. The
module's backup SHALL capture any state the aspect wrote.

#### Scenario: Upgrade widens aspect scope

- **WHEN** a module upgrade changes the aspect's `applicable_zones` or `triggers`
- **THEN** celilo SHALL block the upgrade until the operator re-approves the new
  scope

#### Scenario: Upgrade changes only aspect content

- **WHEN** a module upgrade changes the aspect role files but not its scope
- **THEN** the upgrade SHALL proceed without a re-approval prompt and fire
  `on_aspect_change`

### Requirement: Appliance / API-only systems are skipped

A system reachable only via API (no shell), marked `api_only: true` on its
machine/container record, SHALL be skipped by the aspect runner before fan-out.
The `api_only` flag is the only per-system escape valve; any system with SSH
access in a targeted zone SHALL receive the aspect.

#### Scenario: Aspect fan-out reaches an api_only system

- **WHEN** the aspect runner walks systems in a targeted zone
- **AND** a system has `api_only: true`
- **THEN** the runner SHALL skip that system rather than attempt to run the aspect
