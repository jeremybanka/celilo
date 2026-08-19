# Module Pause

## Purpose

Pausing takes a module out of celilo's control plane without uninstalling it, so that a
capability provider its consumers depend on can be removed and replaced. A paused module
keeps its configuration, secrets, IPAM allocations and placement, stops participating in
event dispatch and health checking, and cannot return to service without a redeploy — which
is what rebinds it to whatever provider is present when it comes back.

## Requirements

### Requirement: Pausing quiesces control-plane participation

Pausing a module SHALL stop it participating in celilo's control plane: it SHALL NOT
receive dispatched events or timer-driven hook invocations, its health checks SHALL NOT run,
and its alerts SHALL be suppressed for the duration of the pause.

Pausing SHALL preserve, unchanged, the module's user configuration, secrets, IPAM/VMID
allocations, zone placement, and deployment state. Pausing is not a partial uninstall and
SHALL NOT run the module's `on_uninstall` hook.

#### Scenario: A paused module receives no dispatched work

- **WHEN** a module is paused and an event it subscribes to is emitted
- **THEN** celilo SHALL NOT invoke that module's hook for the event

#### Scenario: A paused module's timer hooks do not run

- **WHEN** a module is paused and a timer interval it subscribes to elapses
- **THEN** celilo SHALL NOT invoke the module's timer-driven hooks

#### Scenario: Configuration and allocations survive a pause

- **WHEN** a module is paused and then unpaused
- **THEN** its user configuration, secrets, allocated IP and VMID, and zone placement
  SHALL be identical to their values before the pause

#### Scenario: Pausing does not run uninstall cleanup

- **WHEN** a module that registered cross-module state is paused
- **THEN** celilo SHALL NOT run its `on_uninstall` hook and SHALL NOT withdraw that state

### Requirement: Pausing is only permitted from a settled state

Pausing SHALL be permitted for a module that is installed, verified, or in an error state,
and SHALL be refused for a module that has never been deployed or is in an in-flight
lifecycle transition, since pausing mid-transition would strand it.

An errored module is deliberately pausable: quiescing one while it is being worked on is a
legitimate way to stop alert noise, and refusing would push the operator toward suppressing
those alerts by some less visible route.

Pausing SHALL also be refused while the module has an operation in progress.

A module's paused condition SHALL be represented in its lifecycle state, so that code asking
what state a module is in cannot read a paused module as an ordinary deployed one.

#### Scenario: A deployed module can be paused

- **WHEN** pause is requested for a module that is installed or verified
- **THEN** celilo SHALL pause it

#### Scenario: An errored module can be paused

- **WHEN** pause is requested for a module in an error state
- **THEN** celilo SHALL pause it, so its alerts stop while the operator works on it

#### Scenario: An undeployed module cannot be paused

- **WHEN** pause is requested for a module that has been imported but never deployed
- **THEN** celilo SHALL refuse and SHALL explain that there is nothing deployed to quiesce

#### Scenario: A module mid-transition cannot be paused

- **WHEN** pause is requested for a module that is currently generating, deploying, or
  uninstalling
- **THEN** celilo SHALL refuse rather than interrupt the transition

#### Scenario: A module with an operation in flight cannot be paused

- **WHEN** pause is requested for a module that has an operation recorded as in progress
- **THEN** celilo SHALL refuse and SHALL name the operation

#### Scenario: Unpause determines the resulting state by redeploying

- **WHEN** a paused module is unpaused
- **THEN** its resulting lifecycle state SHALL be whatever its redeploy establishes, and
  celilo SHALL NOT need to have recorded a pre-pause state to restore

### Requirement: Pausing does not stop infrastructure by default

Pausing SHALL NOT stop, destroy, or reconfigure the module's infrastructure unless the
operator explicitly requests it. A paused module's deployed service continues running and
serving traffic.

When infrastructure shutdown IS requested, it SHALL act ONLY on infrastructure celilo
provisioned for that module. For a module on a celilo-provisioned system the container
SHALL be stopped, because celilo created it. For a module hosted on a machine
(machine-pool sense) the request SHALL be reported as **not applicable**: a machine is
operator-pre-provisioned, may predate celilo, and may run work celilo has never been told
about, so stopping it or its services reaches outside what celilo owns. For a module that
declares no system at all — a driver that reaches a device over the network — the request
SHALL be reported as having nothing to stop.

None of these cases SHALL fail the pause: quiescing the control plane is what pausing is
for, and infrastructure shutdown is an opt-in convenience on top of it.

This is an ownership rule, not a capability limit. celilo could reach a machine over SSH;
it declines to, for the same reason a module must not own its host's size — the host
outlives any one module's configuration.

#### Scenario: Default pause leaves the service running

- **WHEN** a module with a deployed container is paused without requesting infrastructure
  shutdown
- **THEN** the container SHALL remain running and continue serving requests

#### Scenario: Explicit shutdown stops a provisioned container

- **WHEN** a module on a celilo-provisioned system is paused with infrastructure shutdown
  requested
- **THEN** celilo SHALL stop that container and SHALL record that the pause included
  infrastructure shutdown

#### Scenario: Shutdown on a machine-hosted module is not applicable

- **WHEN** a module hosted on a machine (machine-pool sense) is paused with infrastructure
  shutdown requested
- **THEN** celilo SHALL complete the pause, SHALL report the request as not applicable
  because the machine is not celilo-provisioned, and SHALL NOT stop the machine or any
  service on it

  > The safety property the previous wording protected — never stop the machine, which may
  > host other modules — now holds a priori rather than by careful implementation, since
  > celilo does not touch operator-managed hosts at all.

#### Scenario: Shutdown on a systemless driver module reports nothing to stop

- **WHEN** a module declaring no `requires.system` is paused with infrastructure shutdown
  requested
- **THEN** celilo SHALL complete the pause and SHALL report that the module has no
  infrastructure to stop

### Requirement: Unpausing redeploys the module

Unpausing SHALL redeploy the module rather than merely re-enabling it. The redeploy
re-resolves the module's required capabilities against the providers present at that moment,
which is how a consumer rebinds after its provider has been replaced, and how
provider-local state that did not survive the swap is recreated from the consumers that own
it.

A module SHALL NOT return to control-plane participation without that redeploy having
succeeded.

#### Scenario: Unpause rebinds to a replacement provider

- **WHEN** a consumer is paused, the provider of a capability it requires is removed and a
  different module providing the same capability is installed, and the consumer is then
  unpaused
- **THEN** the consumer's redeploy SHALL resolve that capability to the new provider

#### Scenario: A failed unpause leaves the module paused

- **WHEN** unpausing a module and its redeploy fails
- **THEN** the module SHALL remain paused and SHALL NOT receive dispatched work

#### Scenario: Unpause recreates provider-local state via the consumer

- **WHEN** a consumer that registers a port forward is unpaused after its firewall provider
  was replaced
- **THEN** the consumer's redeploy SHALL re-register that port forward with the new provider

### Requirement: Cascade pause and unpause walk dependency order

Pausing or unpausing with cascade requested SHALL compute the module and all its transitive
consumers and act on them in dependency-safe order, so the operator does not compute
dependency order by hand.

Cascade pause SHALL proceed consumers-first. Cascade unpause SHALL proceed providers-first,
because unpausing redeploys and a redeploy resolves capabilities, so a provider MUST be live
before any of its consumers redeploy.

The dependency relation used SHALL treat a module as a consumer if it declares the
capability under either `requires` or `optional`.

#### Scenario: Cascade pause pauses consumers before providers

- **WHEN** cascade pause is requested for a provider with a chain of transitive consumers
- **THEN** celilo SHALL pause every transitive consumer and the provider, ordering each
  consumer before the provider it depends on

#### Scenario: Cascade unpause unpauses providers before consumers

- **WHEN** cascade unpause is requested over a previously paused set
- **THEN** celilo SHALL unpause each provider before any module that depends on it

#### Scenario: Optional consumers are included in the cascade

- **WHEN** a module declares a capability under `optional` and cascade pause is requested
  for that capability's provider
- **THEN** that module SHALL be included in the paused set

#### Scenario: A dependency cycle is rejected

- **WHEN** cascade is requested and the affected modules' manifests declare a dependency
  cycle
- **THEN** celilo SHALL refuse the operation and name the cycle rather than pausing a
  partial set

### Requirement: A pause plan is inspectable before execution

A pause or unpause operation SHALL be able to report exactly what it would do — which
modules, in what order, and whether infrastructure would be stopped — without performing
it.

Because a cascade affects modules the operator did not name, celilo SHALL obtain
confirmation before executing one. That confirmation SHALL be raised as an event-bus
interview question so the operation is drivable without an attached terminal, and an
explicit operator flag SHALL satisfy it without prompting.

#### Scenario: Dry run performs no action

- **WHEN** a cascade pause is requested in dry-run form
- **THEN** celilo SHALL print the ordered set of affected modules and SHALL leave every
  module unpaused

#### Scenario: Cascade asks before acting

- **WHEN** a cascade pause is requested without a confirmation flag
- **THEN** celilo SHALL raise an interview question naming the affected modules and SHALL
  NOT pause anything until it is answered

#### Scenario: Headless cascade proceeds on an explicit flag

- **WHEN** a cascade pause is requested with the confirmation flag and no terminal attached
- **THEN** celilo SHALL execute the pause without raising an interview question

### Requirement: Paused modules are conspicuous

Because a pause suppresses the alerting that would otherwise report the module as down, the
paused condition itself SHALL be conspicuous.

Module listings and status output SHALL show that a module is paused and how long it has been
paused. A pause SHALL record the reason it was taken. The system health check SHALL report a
failure for **any** paused module — a pause is a degraded state, and there is no duration
after which it becomes acceptable.

Additionally, while any module is paused, **every** management-API command response SHALL
carry a warning naming the paused modules and how long they have been paused. This matters
because it does not depend on the operator choosing to look: a forgotten pause is discovered
incidentally, while doing something unrelated.

#### Scenario: Listings show paused state and duration

- **WHEN** a module has been paused and the operator lists modules or asks for its status
- **THEN** the output SHALL identify the module as paused and SHALL include how long it has
  been paused

#### Scenario: Doctor reports any paused module

- **WHEN** a module is paused, for any duration, and the system health check runs
- **THEN** the health check SHALL report a failure naming that module and its pause duration

#### Scenario: Unrelated commands warn while anything is paused

- **WHEN** any module is paused and the operator runs a management-API command unrelated to
  that module
- **THEN** the response SHALL include a warning naming the paused modules and their pause
  durations

#### Scenario: No warning when nothing is paused

- **WHEN** no module is paused and the operator runs a management-API command
- **THEN** the response SHALL NOT include a paused-module warning

#### Scenario: A paused module is not reported as unhealthy

- **WHEN** a module is paused and health checks are evaluated
- **THEN** celilo SHALL report the module as paused rather than as failing a health check

### Requirement: Pause and unpause are idempotent and resumable

Pausing an already-paused module, or unpausing an unpaused one, SHALL succeed without
changing anything. A cascade interrupted partway SHALL leave the modules it already acted on
in their new condition and the remainder untouched, and re-running the same cascade SHALL
complete the remaining work rather than repeating or reversing what was done.

#### Scenario: Re-pausing is a no-op

- **WHEN** pause is requested for a module that is already paused
- **THEN** celilo SHALL succeed and SHALL leave the original pause timestamp and reason
  unchanged

#### Scenario: An interrupted cascade resumes

- **WHEN** a cascade pause is interrupted after pausing some of its set and is then
  re-requested
- **THEN** celilo SHALL pause only the modules still unpaused and SHALL report the ones
  already done

#### Scenario: A cascade continues past a member already in the target condition

- **WHEN** cascade unpause is requested for a module that is already unpaused, and modules
  that depend on it are still paused
- **THEN** celilo SHALL accept the request, SHALL NOT treat the named module's condition as an
  error or a reason to halt, and SHALL continue on to unpause the dependent modules

#### Scenario: An already-unpaused cascade member is not redeployed

- **WHEN** a cascade unpause encounters a member that is already unpaused
- **THEN** celilo SHALL skip that member without redeploying it

#### Scenario: Partial cascade leaves a safe state

- **WHEN** a cascade unpause fails on one module
- **THEN** the modules not yet unpaused SHALL remain paused and quiesced rather than
  partially bound
