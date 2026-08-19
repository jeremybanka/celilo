## ADDED Requirements

### Requirement: Providers are told when a consumer is removed

celilo SHALL define an `on_consumer_removed` lifecycle hook. A module that mints
per-consumer state declares it; celilo dispatches it during `module remove`, once
per provider module of any capability the departing module consumed, carrying one
framework-injected input — `consumer`, the departing module's id — and returning
no outputs.

The hook SHALL NOT receive the list of capabilities the consumer used. A provider
that cannot answer "what do I hold for this module" without being told has failed
to record the consumer's id at the point the state was minted, which is where the
defect is fixed.

A capability MAY have several provider rows; every provider of every consumed
capability SHALL be notified, deduplicated to one dispatch per provider module. A
provider that needs to withdraw nothing declares no hook, and the dispatch SHALL
succeed.

#### Scenario: A provider withdraws state for a departing consumer

- **WHEN** a module that consumed `public_web` is removed
- **THEN** celilo SHALL dispatch `on_consumer_removed` to the module providing
  `public_web`, carrying the departing module's id
- **AND** the provider SHALL withdraw the routes it holds for that consumer

#### Scenario: One dispatch per provider, not per capability

- **WHEN** a departing consumer used two capabilities provided by the same module
- **THEN** that provider SHALL receive exactly one `on_consumer_removed` dispatch

#### Scenario: A provider with no hook is not an error

- **WHEN** a provider of a consumed capability declares no `on_consumer_removed`
- **THEN** the dispatch SHALL report the hook as not defined and the removal SHALL
  continue

### Requirement: Withdrawal converges as if the consumer were already gone

celilo SHALL NOT mutate the consumer's registrations before dispatching. The hook
computes its provider's desired state EXCLUDING the departing consumer and renders
it; celilo deletes the consumer's rows afterwards.

Deleting first and asking the provider to reconcile afterwards is rejected: a
failed reconcile would leave the registry claiming the state is gone while the
system still carries it, a divergence with no operator-visible cause.

#### Scenario: State another consumer still owns survives

- **WHEN** two consumers own the same port forward and one of them is removed
- **THEN** the provider's converge SHALL still render that forward, because a
  consumer that has not departed still claims it

#### Scenario: Rows are deleted after the hook, not before

- **WHEN** `on_consumer_removed` runs
- **THEN** the departing consumer's registrations SHALL still be readable to the
  provider during the hook
- **AND** SHALL be deleted only once the dispatch has completed

### Requirement: A failed withdrawal marks the provider, never blocks the removal

A provider whose `on_consumer_removed` throws SHALL be marked ERROR, with an
`errorMessage` naming the departing consumer and the raw hook error. The removal
SHALL proceed regardless.

ERROR is the honest label because the hook is a full converge: a failure means the
provider's state is unknown, not merely stale. An ERRORed provider SHALL keep
serving its capabilities; the flag surfaces as a `blocked`-severity `system audit`
finding rather than refusing use.

Dispatch SHALL be sequential in a deterministic order and SHALL continue past a
failure, so every provider is told even when an earlier one failed. Stopping early
would leave MORE providers holding state for a module that is about to disappear.

#### Scenario: One provider fails and the module is still removed

- **WHEN** a provider's `on_consumer_removed` throws during a removal
- **THEN** the departing module SHALL still be removed
- **AND** that provider SHALL be marked ERROR with the consumer and the error
  recorded in `errorMessage`

#### Scenario: A failure does not stop the remaining providers

- **WHEN** the first of three providers fails
- **THEN** the other two SHALL still receive `on_consumer_removed`
- **AND** each failure SHALL be recorded on its own provider

#### Scenario: An unreachable provider does not wedge the fleet

- **WHEN** a provider is unreachable
- **THEN** removals of its consumers SHALL still complete

### Requirement: Paused and undeployed providers are skipped

A PAUSED provider SHALL NOT receive `on_consumer_removed`; the dispatch SHALL
report it as skipped and log a warning naming the provider and the consumer whose
state it is keeping. Nothing was attempted, so the provider SHALL NOT be marked
ERROR.

A provider that has not been deployed SHALL likewise be skipped, using the same
`deployed` predicate the removal guard uses (a state outside IMPORTED, VALIDATED
and CONFIGURED), so the guard and the cleanup keep one definition of a live
provider. Capabilities are registered at import rather than at deploy, so the
capabilities table routinely names providers that were never deployed.

#### Scenario: A paused provider keeps its state and says so

- **WHEN** a consumer is removed and one of its providers is PAUSED
- **THEN** that provider SHALL be skipped, not marked ERROR
- **AND** a warning SHALL name the provider and the departing consumer

#### Scenario: An imported-but-undeployed provider is skipped

- **WHEN** a provider is registered in the capabilities table but has never been
  deployed
- **THEN** it SHALL NOT receive `on_consumer_removed`

### Requirement: One authoritative list of hook names

The set of lifecycle hook names SHALL exist in exactly one place, exported from
`@celilo/capabilities` as a `HOOK_NAMES` array with `HookName` derived from it.
The manifest contract and the manifest schema SHALL be built from that array so
the type-checker enumerates the names and a missing entry is a compile error.

Hand-maintained duplicate lists SHALL NOT exist. A test asserting several lists
agree is rejected: it makes the bad shape permanent and supervised.

#### Scenario: Adding a hook name is a single edit

- **WHEN** a new lifecycle hook name is added to `HOOK_NAMES`
- **THEN** the manifest contract SHALL fail to type-check until it carries a
  signature for that name
- **AND** no other list SHALL need editing

## MODIFIED Requirements

### Requirement: Uninstall cleanup

On module removal, celilo SHALL run the module's declared `on_uninstall` cleanup
functions (reversing state the module owns alone, such as revoking accounts it
created and removing its own DNS records) and then delete the module's own data —
its secrets, configuration data, recorded function calls, and installation record.
A cleanup function whose target provider is no longer available SHALL be skipped
rather than block removal.

Withdrawing state a PROVIDER minted on the departing module's behalf is NOT the
departing module's job. That withdrawal happens through `on_consumer_removed` on
the provider. A consumer MAY acquire state through a capability and SHALL NOT
withdraw it: withdrawal methods are removed from the consumer-facing capability
surface, so a teardown that still calls one does not compile.

celilo core SHALL NOT call any single capability's cleanup by name from the
generic removal path. The hardcoded `cleanupWebRoutesForModule` call and the
`web-route-cleanup` service are deleted; the provider withdraws its own routes
through the hook.

#### Scenario: Cleanup reverses state the module owns

- **WHEN** a module that created its own DNS records is uninstalled
- **THEN** celilo SHALL invoke the declared cleanup functions to remove those
  records before deleting the module's own data

#### Scenario: Missing cleanup target is skipped

- **WHEN** an `on_uninstall` cleanup targets a provider module that has already been
  removed
- **THEN** celilo SHALL skip that cleanup and continue removing the module

#### Scenario: A consumer does not withdraw provider-minted state

- **WHEN** a module that exposed ports through `firewall` is removed
- **THEN** its `on_uninstall` SHALL NOT withdraw those forwards
- **AND** the firewall provider SHALL withdraw them through `on_consumer_removed`

#### Scenario: No capability is cleaned by name from core

- **WHEN** any module is removed
- **THEN** the removal path SHALL dispatch the generic hook only
- **AND** SHALL NOT import or call a cleanup helper specific to one capability

### Requirement: Lifecycle hooks

Celilo SHALL define six lifecycle hook types, each a script receiving a
`HookContext` (module `config`, decrypted `secrets`, a `logger`, capability
function interfaces from provider modules, a `debug` flag, and a screenshot
directory):

- `validate_config` — after configuration, before deployment; tests external
  connectivity and may store outputs as secrets.
- `container_created` — after Terraform provisions, before Ansible.
- `on_install` — after Ansible succeeds; used for cross-module coordination.
- `on_uninstall` — during removal; cleans up state the module owns alone.
- `on_consumer_removed` — on a provider, when a module that consumed one of its
  capabilities is removed; withdraws what it minted for that consumer.
- `health_check` — verifies the module is operational.

Modules SHALL also be able to declare **capability function hooks** — keyed by
function name with `inputs` and `outputs` — invoked by other modules via
cross-module calls. Hooks run under a configurable total timeout (default 60s) and
an idle timeout (30s with no output), extended in debug mode, and SHALL be
invocable in isolation for testing.

#### Scenario: on_install coordinates across modules

- **WHEN** a module's Ansible deployment completes successfully
- **THEN** celilo SHALL run its `on_install` hook, through which it can call
  provider capabilities (e.g. expose firewall ports, register a DNS record)

#### Scenario: Idle hook is terminated

- **WHEN** a hook produces no output for longer than the idle timeout
- **THEN** celilo SHALL terminate it rather than hang indefinitely
