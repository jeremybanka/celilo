## Why

celilo can detect nearly every failure it cares about and can tell no one. Module
`health_check` hooks exist in 13 modules, `celilo system audit` implements 14
drift/health checks, and the SQLite event bus already does durable delivery with
retry, dedup keys, and a supervised dispatcher. All of it is pull-only: an
operator has to run a command to learn anything. Nothing is scheduled, nothing
has a lifecycle, and there is no way for celilo to reach a human.

The gap is delivery and state, not detection. This change adds the missing
middle — scheduled monitors, an alert lifecycle with topology-derived
suppression, people/routes/escalation policies — and one bidirectional transport
(Signal) that doubles as an interview responder, making deploys answerable from a
phone.

## What Changes

**Monitoring**
- Scheduled execution of existing `health_check` hooks and existing
  `services/audit/*` checks. No new hook type; `health_check` already returns
  `pass|warn|fail` per named item, which is the right granularity.
- `hooks.health_check.interval` added to the module manifest as the module's
  *suggested* cadence; the operator's effective schedule lives in a new
  `monitors` table on celilo-mgr and always wins.

**Alerting**
- Stable alert keys (`module:caddy/check:cert-validity`), with a distinct
  module-level key (`module:caddy`) meaning "the check could not run at all".
- Resolution by set difference against the previous run's failing set, with an
  explicit carve-out: a run that *errored* resolves nothing.
- Alert lifecycle: pending (grace) → firing → acked / suppressed → resolved.
- Suppression edges **derived** from the existing `module_systems` topology, not
  configured. A machine-down alert suppresses every module alert on that machine.
  A deploy is the same mechanism with a time-boxed source, which delivers
  deploy-window auto-silencing for free.

**Notifications**
- New `notification` capability. Transports are ordinary modules — `signal`
  (hosts a signal-cli daemon), and later deployless credential-only modules on
  the `namecheap` pattern (Twilio, SMTP). No parallel service registry.
- New `people` and `routes` tables. A route is a person's address on a
  transport plus its policy; recipient addresses never live in module config, so
  adding a person never requires a redeploy.
- Named, reusable `escalation_policies` referencing routes.
- Per-delivery reply tokens. Inbound `ack` over Signal acknowledges an alert.
- **The unification**: the same send path, token table, and inbound path serve
  both alert acks and `interview.required.*` replies, making headless deploys
  answerable from a phone.

**Explicitly not changing**
- `packages/event-bus` — zero new primitives. Escalations snap to the existing
  `timer.tick.5m`.
- The `firewall` capability's `expose_service` name (an ABI break whose
  fleet-wide republish cost is not justified by the mild overload).

**Related but separate**
- `celilo service` → `celilo container-service` CLI rename. Agreed, but it does
  not gate this change and ships on its own.

## Capabilities

### New Capabilities
- `alerting`: monitors, alert identity and lifecycle, topology-derived
  suppression, ack / silence semantics, escalation policies, and coverage
  findings for modules nothing is watching.
- `notifications`: the `notification` capability contract, people and routes,
  outbound delivery with reply tokens, and inbound message handling.

### Modified Capabilities
- `module-health-checks`: gains scheduled (unattended) execution of the existing
  `health_check` hook, the failing-key-set result contract, the
  could-not-execute distinction, and an observed-health column on
  `celilo module list`. Modifies the SSH-execution requirement to bound
  scheduled runs, and the INSTALLED ↔ VERIFIED requirement so that scheduled
  runs do **not** drive state transitions.
- `headless-cli-interview`: gains a notification-transport responder alongside
  the existing three, with terminal precedence when a TTY is attached, and the
  rule that messaging transports decline the secret family.

An earlier draft proposed a separate `monitoring` capability. It was dissolved:
every requirement in it was a rule about health checks or about monitors, and
belongs in the spec that owns that subject rather than in a second spec that
would compete with `module-health-checks` for authority over the same hook.

## Impact

**New tables** (`apps/celilo/src/db/schema.ts` + a drizzle migration):
`people`, `routes`, `escalation_policies`, `escalation_steps`, `monitors`,
`alerts`, `notification_deliveries`, `suppression_windows`.

**Modified**
- `schemas/module-manifest.schema.json` — `hooks.health_check.interval`.
- `packages/capabilities/` — new `notification` capability contract.
- `apps/celilo/src/services/events-daemon.ts` — a ~10s inbound receive poller
  alongside the existing dispatcher loop.
- `apps/celilo/src/services/health-runner.ts` — callable unattended, without
  FuelGauge, with a bounded concurrency budget.
- `apps/celilo/src/services/audit/*` — checks become individually schedulable.
- New CLI: `celilo person`, `celilo route`, `celilo monitor`, `celilo alerts`,
  `celilo escalation-policy`. Each needs completion coverage
  (`bun run test:completion`) and appears in the MCP tool surface automatically
  via `celilo commands --json`.

**New module**: `modules/signal/`.

**Existing requirement this change must honour**: `headless-cli-interview`
already mandates *"Secrets never travel in a reply payload"*. The Signal
responder complies by declining the `secret.required.*` family outright (design
D11) — a messaging transport cannot satisfy an out-of-band-write requirement
when the inbound channel is itself the exposure.

**Deferred out of MVP**: Twilio/SMTP/Matrix transports, dead-man's switch,
alert-path self-test, Prometheus/LGTM, inbound grammar beyond bare `ack`.
