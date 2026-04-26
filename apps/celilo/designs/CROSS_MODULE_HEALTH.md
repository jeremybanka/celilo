# Cross-Module Health Checks

## Context

Today, `module health <id>` runs a per-module `health_check` hook
that verifies the *module itself* is alive (process running,
config loaded, internal sanity). It cannot tell you whether a
module's *dependencies* are reachable from the module's
perspective.

Concrete failure modes that pass per-module health but break the
system:

- `caddy` is up and serving a route, but the upstream `homebridge`
  it points at refuses connections. `caddy health` is green;
  routes 404.
- `lunacycle` is up and the `dns_registrar` capability provider
  (`namecheap`) is up, but the network path between them is
  partitioned. Both health checks pass; emails fail to send.
- `dns-internal` is configured, but its TSIG key drifted vs. the
  `firewall` capability's expectation. Neither provider notices;
  records silently don't update.

We want to surface "consumer X cannot reach provider Y" as a
distinct signal in the audit, on top of the per-module checks.

## User's Vision

A **capability-driven probe contract**. Each capability defines a
`probe()` function as part of its TS interface. Consumers exercise
the probe at audit time to verify that whatever their module
expects to *do* with that capability still works end-to-end.

The audit gains a `cross_module_health` category that:

1. For each installed consumer module's `requires.capabilities`,
2. Locates the live provider for each capability,
3. Calls the provider's `probe()` from the consumer's runtime
   context (or simulates it, see D2),
4. Reports unreachable/misbehaving probes as `drift` findings.

`probe()` is fast, idempotent, and read-only. Anything heavy goes
in `health_check`, not here.

## Design Decisions

### D1. Probe lives on the capability, not the module

Each capability in `@celilo/capabilities` adds a `probe(): Promise<ProbeResult>`
method to its TS interface. Adding it to the *capability* (not the
module) means:

- One contract per capability — every provider implements `probe`
  the same way.
- Consumers don't need probe-specific code — they call
  `capability.probe()` like any other capability function.
- Versioning is handled by the existing capability ABI registry.
  Adding `probe` is a minor bump (additive method); breaking
  changes follow the major bump rules.

```ts
export interface PublicWebCapability {
  // existing methods…
  probe(): Promise<ProbeResult>;
}

export interface ProbeResult {
  reachable: boolean;
  /** Round-trip latency in ms when reachable. */
  latencyMs?: number;
  /** Short failure description when not reachable. */
  message?: string;
  /** Optional capability-specific diagnostics. */
  details?: Record<string, unknown>;
}
```

### D2. The audit calls probes from the celilo host

The first cut runs probes from the celilo host's perspective, not
each consumer module's host. Reasoning:

- We already have credential + capability resolution logic on the
  celilo host. Re-implementing it inside each consumer for the
  sake of the probe is wasted work.
- Most "cross-module reachable?" failures are infrastructure-level
  (firewall, DNS, certs). The celilo host is roughly as good a
  vantage point as any consumer module for those.
- A future iteration can run probes inside each consumer's
  runtime via the existing hook system if the celilo-host
  perspective proves insufficient.

The cost: the audit can miss "the celilo host can reach X but
caddy can't" cases (asymmetric network partitions, per-zone
firewalls). We accept this for V1 and document it.

<!-- COMMENT: ok with celilo-host vantage for V1, or do you want
the more correct (and more expensive) "run probe from each
consumer" path from the start? -->

### D3. Probe failures are `drift`, not `blocked`

A failed probe means "consumer-provider edge is broken right now."
That's drift in the operational sense — the system isn't behaving
as configured, but `system update` can't fix it (it's a runtime
issue, not a configuration issue). The user has to investigate.

`actionable: false` — there's no single celilo command to "fix"
network partitions. The remediation field carries diagnostic
guidance.

### D4. Findings are subject = consumer, not provider

If `caddy` requires `dns_registrar` and namecheap's probe fails,
the finding is `subject: caddy` ("caddy cannot reach its DNS
registrar provider"). Reasoning:

- The user thinks about it as "caddy is broken" — not "namecheap
  is broken in caddy's eyes." (Multiple consumers can each have
  different opinions about the same provider.)
- A single broken provider with N consumers fans out to N
  consumer-perspective findings, surfacing the actual blast
  radius.

When all consumers of the same provider fail with the same probe
error, the audit collapses to one `provider_unreachable` finding
keyed on the provider — same pattern as `module_versions`'s
"registry unreachable" collapse.

<!-- COMMENT: confirm the collapse rule. Alternative: one finding
per consumer always, never collapse. The collapse keeps noise
down but masks "8 things depend on this." -->

### D5. Optional capabilities are probed too, but with `severity: drift` not warning

If a consumer's `optional.capabilities[X]` provider is unreachable,
the consumer keeps working (by definition — it's optional). But
the user probably still wants to know. Same drift severity, same
probe contract.

### D6. Probes are bounded — 5s timeout

Each probe must return within 5 seconds. The audit wraps every
probe call in a timeout; a probe that exceeds it counts as
unreachable with `message: 'probe timeout'`.

This bounds total audit time. With 8 consumers each probing 2
capabilities in parallel, the audit-level latency is at most ~5s
even when everything is broken.

### D7. Audit category name: `cross_module_health`

Distinct from `health` (per-module) so the user can filter and so
the TUI displays them in separate Categories rows.

The existing `health` category continues unchanged — both run.

### D8. Backward compatibility

Adding `probe()` to existing capability interfaces is a minor
version bump (additive method). Provider modules built against an
older SDK won't have `probe()` defined; the audit treats a missing
method as "skip this consumer-provider edge with a debug-level
note, no finding." Once providers are rebuilt against the new SDK,
their probes participate.

This is the same pattern the capability ABI audit already uses.

### D9. Probe authoring

Each capability owner writes the `probe()` implementation alongside
the rest of the capability. Standard probes:

- `public_web.probe()` — HTTP GET on the provider's health endpoint
  (or `/` if no health endpoint configured).
- `dns_registrar.probe()` — list zones API call.
- `firewall.probe()` — verify the provider's API responds and
  returns at least one expected rule.
- `dns_internal.probe()` — DNS query for a known record.
- `idp.probe()` — `.well-known/openid-configuration` GET.
- `dhcp_server.probe()` — admin API ping.
- `email_reader.probe()` — IMAP NOOP or similar lightweight check.

<!-- COMMENT: confirm that "list of probes per capability" is the
right granularity. Some capabilities might want multiple probes
(e.g. public_web could probe both HTTP and HTTPS). Open to making
probe return an array of named sub-probes. -->

## Implementation Plan

Three phases.

### Phase 1 — Probe contract + first capability

- Add `probe(): Promise<ProbeResult>` to one capability's TS
  interface (start with `public_web` since that's the most-used).
- Bump the capability's contract version (minor).
- Update the AST hash fixture in `capability-contract.test.ts`.
- Write a default probe implementation in the existing public_web
  provider (caddy module).
- Ship — no audit category yet, just the contract surface.

### Phase 2 — Audit category + core run loop

- New `services/audit/cross-module-health.ts` matching the existing
  category shape (deps, audit fn, findings).
- For each consumer module, walks its `requires` + `optional`
  capabilities. For each, looks up the live provider via the
  existing capability registry.
- Calls the provider's `probe()` with a 5s timeout.
- Emits findings per the rules in D3/D4/D5.
- Wires into `runAudit` aggregator and `system-audit.ts`
  buildAuditDeps.
- Tests cover: success, timeout, missing provider, missing probe
  method, all-consumers-fail collapse.

### Phase 3 — Roll probes out across capabilities

- Implement `probe()` on every provider module across all
  capabilities (`dns_registrar`, `firewall`, `dns_internal`, `idp`,
  `dhcp_server`, `email_reader`).
- Bump each capability's contract version.
- Update fixtures.
- E2E test verifying the cross_module_health audit picks up real
  reachability changes (start a module, kill its dependency,
  assert the consumer's finding appears).

## Testing Strategy

**Unit tests** (`services/audit/cross-module-health.test.ts`):
- Probe success → no finding.
- Probe failure → drift finding with consumer as subject.
- Probe timeout → drift finding, message='probe timeout'.
- Provider missing in registry → debug note, no finding.
- Provider's SDK doesn't ship probe → debug note, no finding.
- All-consumers-of-same-provider fail → collapse to one
  `provider_unreachable` finding.

**Capability contract tests** — extended to assert each
capability's interface includes `probe`. The existing AST-hash
fixture catches accidental contract changes.

**E2E tests** (`packages/e2e/...`) — one scenario:
1. Deploy caddy + a backend module.
2. Confirm `cross_module_health` audit reports clean.
3. Stop the backend.
4. Re-run audit. Confirm `caddy → backend` finding appears.
5. Restart the backend.
6. Re-run audit. Confirm finding clears.

## Critical Files

**New:**
- `apps/celilo/src/services/audit/cross-module-health.ts`
- `apps/celilo/src/services/audit/cross-module-health.test.ts`
- `packages/e2e/tests/cross-module-health/...` (E2E)

**Modified:**
- `packages/capabilities/src/<each>.ts` — add `probe()` to each
  capability interface
- `packages/capabilities/src/capability-contract.ts` — bump each
  affected version
- `packages/capabilities/src/capability-contract.test.ts` — update
  AST-hash fixture
- `apps/celilo/src/services/audit/types.ts` — add
  `cross_module_health` to `DriftCategory`
- `apps/celilo/src/services/audit/index.ts` — wire the new audit
- `apps/celilo/src/cli/commands/system-audit.ts` — populate deps
- `modules/<each-provider>/scripts/...` — implement `probe()`

**Reference (read, don't modify):**
- `apps/celilo/src/services/audit/health.ts` — per-module health
  pattern
- `packages/capabilities/src/capability-registry.ts` — how
  consumers resolve providers
- `apps/celilo/src/hooks/capability-loader.ts` — how providers
  expose capability functions

## Future Work

- **Probes from the consumer's host.** Run probes inside the
  consumer's runtime via the hook system, instead of from the
  celilo host. Catches asymmetric partitions.
- **Multi-probe per capability.** A capability that wants HTTP +
  HTTPS + WebSocket all probed gets a `probe(): Probe[]` array.
- **Cached probe results.** Repeated audits can re-use a probe
  result from the last 30s (configurable) so the audit is cheaper
  to re-run.
- **Probe-driven recovery.** If a probe fails, the framework can
  trigger a `recover()` capability function (separate design).
- **Cross-zone probe matrix.** For each zone pair (internal ↔
  app, app ↔ external), audit one canonical probe to confirm the
  zone-routing layer works at all.
