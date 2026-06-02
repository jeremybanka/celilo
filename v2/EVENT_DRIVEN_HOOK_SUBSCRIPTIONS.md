# Event-Driven Hook Subscriptions

## Status

**Shipped (2026-06-02).** Mechanism + DNS migration + the e2e dispatcher (L6)
are all in; `technitium-pipeline` and `knot-unbound-dns` are green, including a
stage that exercises dispatcher-delivered event-path registration AND
deregistration. Surfaced + fixed five latent bugs in never-exercised paths
(dispatcher SQLITE_MISMATCH/ISS-0010, e2e CA trust for npm, three homebridge
deploy bugs); two more filed (ISS-0008 machine-deploy IP, ISS-0009 backfill of
undeployed modules). Spun out of the INTERNAL_DNS D5 work
([[v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]]) when the DNS-specific
`celilo internal-dns handle-event` command proved to be a general gap.

## Context

A module subscribes to event-bus events via its manifest `subscriptions:`
block. Today a subscription's `handler:` is a shell-command string the
dispatcher runs as a subprocess (`dispatcher.ts` `runOne` → `Bun.spawn`).

To react to an event by running one of the module's **own hooks**, that hook
needs backend (DB, capability loader, master key, `runNamedHook`). A module
script can't import backend — not for security, but for **portability**:
module scripts are copied to a data dir and distributed through the registry,
which breaks relative imports into the backend tree. So the only path was a
bespoke backend CLI command (`celilo internal-dns handle-event`) shelled into
by the subscription.

That command is wrong on three counts: it's DNS-specific (every future module
that wants this would reinvent it), it reads as plumbing dressed up as a user
command, and "must be a celilo command" provides **zero** security — a spawned
`celilo …` subprocess inherits the same env, master key, and DB access as any
other handler.

## Decision

Make "react to an event with one of my hooks" a **first-class, declarative**
subscription mode, executed via a **single generic subprocess runner**.

```yaml
subscriptions:
  - name: dns-register-system
    pattern: system.created.*
    hook: on_system_event          # instead of `handler: <shell command>`
    hook_inputs: { op: register }   # static inputs, visible in the manifest
  - name: dns-deregister-system
    pattern: system.destroyed.*
    hook: on_system_event
    hook_inputs: { op: deregister }
```

- `hook:` and `handler:` are mutually exclusive; a subscription declares
  exactly one. `hook_inputs:` is an optional static input map, only valid
  alongside `hook:`.
- At subscribe-registration time, `hook:` synthesizes the stored handler
  string `celilo events run-hook $self <hook>` (reusing the existing
  `$self`→moduleId substitution). The dispatcher path is unchanged — it still
  just spawns the stored handler.
- `celilo events run-hook <module> <hook>` is **one generic framework
  command**. It reads the event (`$EVENT_ID`), builds
  `inputs = { ...hook_inputs, ...mappedPayload }`, and calls
  `runNamedHook(module, hook, { inputs })`. It is dumb pass-through — it knows
  nothing about DNS.

### Why subprocess, not in-process dispatch

The dispatcher already has an in-process callback path (`bus.onEventHandlers`).
We deliberately do **not** use it here. Hooks run via in-process `import()` in
the executor (`executor.ts` `runScript`), so running a hook inside the
long-lived dispatcher process means a hook that infinite-loops, leaks memory,
or calls `process.exit` takes the dispatcher down with it — and the
dispatcher's promise-based `withTimeout` can only reject a promise, not kill a
runaway. A spawned subprocess is **fault-isolated**: the dispatcher's
`proc.kill()` timeout actually works. The subprocess boundary buys fault
isolation, not security — and that is reason enough to keep it.

### Event → inputs mapping

The runner forwards the event payload as inputs, normalizing keys from the
payload's camelCase (TS convention) to the snake_case hook inputs declare
(manifest / Ansible convention) — e.g. `targetIp` → `target_ip`. Static
`hook_inputs` from the subscription are merged on top. No event-type-specific
logic lives in the runner, so the mechanism generalizes to any (event, hook)
pair.

## First consumer: internal-DNS auto-registration

With this mechanism the DNS bridge nearly vanishes:

- technitium / knot-unbound-internal each declare `on_system_event` plus the
  two `hook:` subscriptions above.
- **The subscriber IS the `dns_internal` provider** (the provider's own
  manifest declares the subscription), so there is no "find who provides
  `dns_internal`" step. The single host comes straight from the event payload.
  Two providers deployed → each runs its own hook over its own zones, which is
  exactly right.
- **Backfill** (a provider deploying must register every pre-existing system)
  can't come through the event path — deliveries bind at emit time, so past
  systems' events are gone. It becomes an explicit loop in the provider's
  deploy path: enumerate deployed systems and
  `runNamedHook(provider, 'on_system_event', { hostname, target_ip, op: 'register' })`
  per host. Deploy already runs hooks in-process, foreground — no isolation
  concern there.

Deleted by the cutover: `services/internal-dns-register.ts` (+ test),
`cli/commands/internal-dns.ts`, and the old inline direct-call path
`services/dns-auto-register.ts`. The `system.created` / `system.destroyed`
emission stays.

## Implementation plan

1. **Schema** — `ModuleSubscriptionSchema` gains `hook?`, `hook_inputs?`;
   `handler` becomes optional; refine to "exactly one of handler|hook" and
   "hook_inputs only with hook".
2. **Subscribe registration** — synthesize the handler from `hook:`; persist
   `hook_inputs` so the runner can read them.
3. **`celilo events run-hook`** — the generic runner + cli routing + completion.
4. **Backfill** — deploy-time loop when a `dns_internal` provider deploys.
5. **Manifests** — technitium + knot declare `on_system_event` + convert their
   two subscriptions to the `hook:` form.
6. **Cutover** — delete the old bridge + inline path and their wiring.
7. **(shipped)** e2e dispatcher (L6): `technitium-pipeline` starts a real
   `celilo events run` dispatcher (detached; the e2e box has no systemd) and a
   new stage asserts event-path register + deregister of a late-deployed module.

## Testing

- Unit: schema xor + hook_inputs validation; subscribe-time handler synthesis;
  `run-hook` payload+hook_inputs→inputs mapping and `runNamedHook` dispatch;
  backfill host enumeration.
- e2e (shipped): technitium + knot register/deregister across all managed
  zones on system.created/destroyed.

## Critical files

- `apps/celilo/src/manifest/schema.ts` — `ModuleSubscriptionSchema`
- `apps/celilo/src/services/module-subscriptions.ts` — registration / synthesis
- `apps/celilo/src/cli/commands/events*.ts` — new `run-hook`
- `apps/celilo/src/services/module-deploy.ts` — backfill
- `modules/{technitium,knot-unbound-internal}/manifest.yml` + `scripts/on-system-event.ts`
- delete: `services/internal-dns-register.ts`, `cli/commands/internal-dns.ts`,
  `services/dns-auto-register.ts`

## Related

- [[v2/INTERNAL_DNS_DHCP_AND_SPLIT_HORIZON.md]] — D5, the first consumer.
- `v2/issues/ISS-0004` — "no surprises": the hook throws on invariant
  violations; the subprocess + bus retry surface them.
