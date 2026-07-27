# Event-Driven Hook Subscriptions

## Purpose

Lets a module react to an event-bus event by running one of its **own hooks**,
declaratively, rather than shelling into a bespoke backend CLI command. A module
script cannot import the celilo backend (module scripts are copied to a data dir and
distributed through the registry, which breaks relative backend imports), yet a hook
needs backend access (DB, capability loader, master key, `runNamedHook`). This
capability bridges that gap with a single generic subprocess runner, replacing per-module
plumbing commands like the old DNS-specific `celilo internal-dns handle-event`.

## Requirements

### Requirement: Declarative hook subscription mode

A module manifest `subscriptions:` entry SHALL support a `hook:` field naming one of the
module's own hooks as an alternative to `handler:` (a shell command). `hook:` and
`handler:` SHALL be mutually exclusive — a subscription declares exactly one. An optional
`hook_inputs:` static input map SHALL be valid only alongside `hook:`. The schema SHALL
enforce both the exclusive-or and the hook_inputs-requires-hook constraints.

#### Scenario: Hook and handler are mutually exclusive

- **WHEN** a subscription declares both `hook:` and `handler:` (or neither)
- **THEN** manifest validation SHALL reject it

#### Scenario: hook_inputs requires hook

- **WHEN** a subscription declares `hook_inputs:` without a `hook:`
- **THEN** manifest validation SHALL reject it

### Requirement: Handler synthesis at registration

At subscribe-registration time a `hook:` subscription SHALL synthesize the stored handler
string `celilo events run-hook $self <hook>`, reusing the existing `$self` → module-id
substitution, and persist any `hook_inputs` so the runner can read them. The dispatcher
path SHALL be unchanged — it still spawns the stored handler string as a subprocess.

#### Scenario: hook becomes a stored handler command

- **WHEN** a module registers a subscription with `hook: on_system_event`
- **THEN** the persisted subscriber row's handler SHALL be `celilo events run-hook
  <module-id> on_system_event` and `hook_inputs` SHALL be persisted for the runner

### Requirement: Generic run-hook runner

`celilo events run-hook <module> <hook>` SHALL be one generic framework command that
reads the event by `$EVENT_ID`, builds `inputs = { ...hook_inputs, ...mappedPayload }`,
and calls `runNamedHook(module, hook, { inputs })`. It SHALL be dumb pass-through
containing no event-type-specific logic, so the mechanism generalizes to any (event,
hook) pair.

#### Scenario: Runner dispatches to the named hook

- **WHEN** a `hook:` subscription's synthesized handler fires
- **THEN** `run-hook` SHALL read the current event, assemble inputs, and invoke
  `runNamedHook` for that module and hook with no knowledge of what the event means

### Requirement: Event payload to hook inputs mapping

The runner SHALL forward the event payload as hook inputs, normalizing keys from the
payload's camelCase (TypeScript convention) to the snake_case that hook inputs declare
(manifest / Ansible convention) — e.g. `targetIp` → `target_ip`. Static `hook_inputs`
from the subscription SHALL be merged on top of the mapped payload.

#### Scenario: camelCase payload normalized and merged

- **WHEN** an event payload carries `targetIp` and the subscription sets `hook_inputs:
  { op: register }`
- **THEN** the hook SHALL receive `target_ip` plus `op: register`, with `hook_inputs`
  taking precedence

### Requirement: Subprocess execution for fault isolation

Hook subscriptions SHALL execute via a spawned subprocess, NOT the dispatcher's
in-process callback path. Because hooks run via in-process `import()` in the executor, a
hook that infinite-loops, leaks memory, or calls `process.exit` inside the long-lived
dispatcher would take the dispatcher down, and the dispatcher's promise-based timeout can
only reject a promise, not kill a runaway. The subprocess boundary SHALL provide fault
isolation (the dispatcher's `proc.kill()` timeout works); it is not a security boundary.

#### Scenario: Runaway hook does not kill the dispatcher

- **WHEN** a hook infinite-loops or exceeds its timeout
- **THEN** the dispatcher SHALL kill the handler subprocess and continue draining other
  deliveries

### Requirement: Deploy-time backfill for provider modules

Because deliveries bind at emit time, past systems' events are gone and cannot reach a
newly deployed subscriber through the event path. A provider that must register every
pre-existing system SHALL do so via an explicit loop in its deploy path — enumerate the
already-deployed systems and call `runNamedHook(provider, <hook>, { ...per-host inputs })`
per host. Deploy already runs hooks in-process and foreground, so no fault isolation is
needed there.

#### Scenario: Provider registers existing systems on deploy

- **WHEN** a `dns_internal` provider is deployed after other systems already exist
- **THEN** its deploy path SHALL enumerate those systems and run its registration hook
  once per host, since their `system.created` events predate the subscription
