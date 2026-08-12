## Why

Celilo deploys can require operator input in three places — module config, module secrets,
and cross-module ensure. Historically all three prompted at the terminal via `@clack/prompts`,
with a `--no-interactive` flag that turned prompts into hard failures. That left only two
modes ("human at a TTY" or "fail fast") and no clean way to drive a deploy from another
process (Claude, an admin UI, an autoresponder) without a human typing or pre-staging every
value. The fix routes each prompt through the event bus as a query event that any subscriber
can answer — first reply wins, no timeout, with a responder-liveness probe on non-TTY deploys
so a missing responder fails loudly instead of hanging (interview probes and bails with no responder, celilo#94).

Already shipped: `services/bus-interview.ts` (`busInterview`), `services/terminal-responder.ts`,
`services/responder-probe.ts`, the `config.required.*` / `secret.required.*` /
`ensure.required.*` event taxonomy (secrets set out-of-band, never on the bus),
`celilo events respond`, and the `busResponder` test fixture.

This change scopes the **unshipped remainder**: retire the `--no-interactive` escape hatch now
that the bus path is proven, ship the Claude config-responder subagent, and finish the design's
polish items (validation re-emit with a bounded retry, and a test-harness safety net for a
missing responder fixture).

## What Changes

- Remove `--no-interactive` entirely: drop the flag from the CLI/registry and the
  `noInteractive` plumbing from `module-deploy.ts` and every downstream service. Its fail-fast
  role is now served by the responder-liveness probe.
- Ship `~/.claude/agents/celilo-config-responder.md`: a subagent subscribed to
  `config.required.*` / `secret.required.*` / `ensure.required.*` that answers from context and
  confirms with the user before setting any secret.
- Validation re-emit: when a winning reply fails a var's `pattern`, re-emit the query with
  `previousError`/`attempt`; bound retries (e.g. 3) then fail with an actionable error.
- Test-harness safety net: a test whose deploy emits a `config.required.*` with no responder
  fixture SHALL fail fast naming the missing fixture, not hang.

## Capabilities

### New Capabilities
- `bus-mediated-interview`: routing deploy-time prompts through the event bus, retiring
  `--no-interactive`, and the responder ecosystem (terminal, Claude subagent, `events respond`).

### Modified Capabilities
<!-- none -->

## Impact

- `apps/celilo/src/cli/commands/module-deploy.ts`, `cli/index.ts`, `cli/command-registry.ts` — drop `--no-interactive`.
- `apps/celilo/src/services/module-deploy.ts` + downstream services (`deploy-ansible.ts`, `deploy-terraform.ts`, `aspect-runner.ts`, `health-runner.ts`, `backup-restore.ts`, `build-stream.ts`, `config-interview.ts`) — drop `noInteractive`.
- `apps/celilo/src/test-utils/bus-responder.ts` + e2e fixtures — remove flag usage; add missing-responder detection.
- `~/.claude/agents/celilo-config-responder.md` (new).
