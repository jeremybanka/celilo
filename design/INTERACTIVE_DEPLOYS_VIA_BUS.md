# Interactive Deploys via the Event Bus

## Context

Celilo deploys can require operator input in three places:

1. **Module config** — variables declared in `manifest.yml#variables.owns` that don't have a default and aren't already set.
2. **Module secrets** — entries in `manifest.yml#secrets.declares` that haven't been provisioned and don't have a `generate:` block (auto-generated secrets bypass the interview entirely).
3. **Cross-module ensure** — when a capability call detects a downstream provider is missing config (`MissingProviderInputError`), and the framework runs the matching `ensure` interview against that provider.

All three currently prompt the operator at the terminal via `@clack/prompts`, with a `--no-interactive` flag that turns the prompts into hard failures (tests, CI, anywhere a human can't type). That's two modes — "human at terminal" and "fail fast" — and there's no clean way to drive a deploy from a different process (Claude, an admin UI, an autoresponder) without either someone literally typing into a TTY or pre-staging every config value via `celilo module config set` calls before the deploy runs.

The event bus opens a single, uniform path: emit the prompt as a query event; let any subscriber reply. The terminal interactive mode becomes just one of several responders, racing the others.

## Approach

When celilo would prompt for a value, it emits a query event on the bus. Every responder that's listening — Claude subagent, terminal-responder if the deploy is running on a TTY, `celilo events respond` from another shell, an autoresponder daemon — sees the event simultaneously. **First reply wins.**

There are no timeouts. The deploy waits until *someone* answers. If nothing is listening (a non-TTY deploy with no responder fixture configured), it hangs — which is the correct semantics for a misconfigured environment, and observable via `celilo events list-pending`. Operators kill the deploy and fix the responder setup. Tests always run with a responder fixture; that's load-bearing.

## Event taxonomy

Three event types, deliberately distinct so subscribers can target what they care about and so secrets stay out of the bus payload entirely. Replies are normal bus events; their `emittedBy` field (already in the bus library's `events` table) identifies the responder by convention — `"claude-config-responder"`, `"terminal:/dev/ttys003"`, `"autoresponder:dev-policy.yaml"`. No new field; the audit trail comes for free.

### `config.required.<module>.<var>` — a non-secret config var

```ts
interface ConfigRequiredPayload {
  module: string;       // e.g. 'lunacycle'
  key: string;          // e.g. 'domain'
  type: 'string' | 'integer' | 'number' | 'boolean' | 'array' | 'object';
  required: boolean;
  description?: string;
  pattern?: string;     // validation regex if declared in manifest
  options?: Array<{ value: string; label: string; hint?: string }>;
  // No `default` — defaults are applied at variable-resolution time
  // before the missing-config check runs. If we got here, no default
  // exists for this var.
}

interface ConfigReply {
  value: unknown;       // typed per ConfigRequiredPayload.type
}
```

Concrete example — lunacycle's `domain` variable:

```ts
// query
{
  module: 'lunacycle',
  key: 'domain',
  type: 'string',
  required: true,
  description: 'The domain LunaCycle registers on…',
}
// reply
{ value: 'example.net' }
```

The reply value flows into the deploy's resolution context exactly as if `celilo module config set <module> <key> <value>` had been called.

### `secret.required.<module>.<key>` — a secret value request

The payload describes the secret but **never carries the value**. The bus log persists; storing decrypted secrets in event payloads would defeat the existing encryption story. The interview only fires for secrets that have NO `generate:` block in the manifest — auto-generated secrets are written directly to the encrypted store at deploy time without ever asking anyone.

```ts
interface SecretRequiredPayload {
  module: string;
  key: string;
  type: 'string' | 'integer' | 'number';
  required: boolean;
  description?: string;
  // No value channel — see below.
}

interface SecretAck {
  acknowledged: true;
}
```

The interaction is:

1. **Deploy emits** `secret.required.<module>.<key>` query event.
2. **Responder receives** the event and decides it can answer (Claude has the value from conversation context, terminal-responder prompts the user, autoresponder pulls from a vault, etc.).
3. **Responder injects** the secret out-of-band by invoking `celilo module secret set <module> <key> <value>` against the encrypted store.
4. **Responder replies** with `{ acknowledged: true }`.
5. **Deploy resumes**, re-reads the secret from the store, continues.

This trades one extra round-trip for keeping the secret value out of every event-log query, retention sweep, debug dump, and cross-host export.

### `ensure.required.<provider>.<ensure-id>` — cross-module ensure flow

Replaces `interviewForEnsureInputs`. One event per ensure (with all `inputs[]` in a single payload), since they're conceptually a single interview — breaking apart the recipe shape into per-input events would lose the relationship between fields.

```ts
interface EnsureRequiredPayload {
  consumer: string;        // who triggered the ensure (whose deploy is blocked)
  provider: string;        // module being ensured
  ensureId: string;        // the `ensure.id` from manifest
  triggerValue: string;    // the value that didn't yet match
  description?: string;
  inputs: Array<{
    target: string;        // 'config.<name>' or 'secret.<name>'
    kind: 'append_to_array' | 'set_in_object';
    prompt: string;
    hint?: string;
    type: string;
  }>;
}

interface EnsureReply {
  values: Record<string, unknown>;   // keyed by `target` from inputs[]
  // For 'secret.*' targets: the responder sets the secret out-of-band
  // (per the secret.required path) and omits the entry from `values`,
  // adding `acknowledged: true` instead.
  acknowledged?: true;
}
```

Including ensure in v1 (instead of deferring to v2) makes the design a true replacement of the existing terminal-interview flow rather than a parallel half-step. Cross-module ensure is where most of `--no-interactive`'s pain lives — it's the most common reason a deploy stalls.

## Race semantics: terminal as a responder

The terminal interactive mode IS a responder. When a deploy starts on a TTY, celilo registers a "terminal-responder" subscription that prompts via `@clack/prompts` and replies. Other responders (Claude subagent, `celilo events respond` from another shell, an autoresponder daemon) are also subscribers. All race for the reply.

**First reply wins.** Subsequent replies for the same query event still land in the events table (harmless metadata) but the deploy has already moved on.

The terminal-responder is the special case that needs cleanup: while it's mid-prompt, another responder may answer. The terminal must abandon the prompt cleanly and tell the user what happened. Approach:

- Between keystrokes (or via a tiny poll loop while clack-prompts is awaiting input), the terminal-responder checks the bus: is this query still in `pending` state, or has a reply landed?
- If a reply landed and `emittedBy` is *not* this terminal: clack-prompts is closed; terminal prints `[answered by <responder-id>: <value>]`; the prompt-loop moves on to the next pending event.
- If the user types a value first: the terminal calls `bus.reply`. If the reply succeeds (this responder won the race), great. If a stale-reply error indicates someone else's reply landed first, the terminal still prints the `[answered by …]` line so the user sees where their input went (it didn't — but the value got filled).

This keeps all the smarts in the responder. The bus library's `query/reply` API stays simple — no winner-vs-runner-up mechanism needed; just first-reply-wins. The terminal-responder is the only subscriber that needs to peek at "is this still pending."

`celilo events respond` is the same code as terminal-responder, just invoked from a different shell. Identical responder logic; different entry point.

## No reply timeout — but a responder-liveness probe (ISS-0025)

There's no `bus_query_timeout_ms` on the *reply*, no fallback-after-N-seconds. Once a responder is confirmed present, the deploy waits as long as it takes for the answer. Reasons:

- Different responders have wildly different latencies (Claude: seconds; terminal: minutes; autoresponder: milliseconds). A timeout that's "right" for one is wrong for another.
- Timeouts created the original "ok now what" question — fall back to terminal? fail? — that the design was supposed to eliminate.

What we do NOT do is let a deploy hang forever when *nothing is listening at all*. The original design said "a deploy waiting forever IS the right semantics when no one's listening" — that was wrong in practice: a non-TTY deploy in a script (or driven by the celilo-deploy skill) with no responder configured produced a silent indefinite hang, while the sibling `module generate` command failed loudly on the identical misconfiguration (ISS-0025). A buried, unanswered query the operator never looks at is indistinguishable from a stuck deploy.

So before emitting an interview query, the deploy-time interview sites (config / secret / ensure / aspect — every call through `busInterviewGuarded`) run a short **responder-liveness probe** (`responder.probe`, ~1.5s) — but ONLY when stdin isn't a TTY (on a TTY the built-in terminal-responder is the responder, so no probe is needed):

- A responder replies → proceed and wait for the real answer with no timeout, exactly as before.
- Nothing replies → throw a `module generate`-style actionable error naming the blocked prompt and the remediations (run in a terminal / `celilo events respond` / `--values`), instead of hanging.

The probe runs per prompt, so it also catches a responder that dies mid-deploy, and it never fires for auto-derived config or auto-generated secrets (those never reach an interview query). This keeps the "no reply timeout" property while closing the silent-hang hole — the two halves of an honest headless deploy: don't silently skip (the aspect-consent interview, ISS-0027) and don't silently hang (this).

## Replacing `--no-interactive`

The flag goes away. It existed only because terminal prompts hang automation; with bus-mediated prompts, automation has a clean way to respond. Removing it cleans up:

- `module-deploy.ts` and downstream — drops the `noInteractive` plumbing entirely.
- Cross-module ensure — no more "non-interactive context detected; rendering recipe instead" branch.
- Test suites — remove the flag from every `net.celilo('module deploy …')` call. Add a responder fixture per test.

The terminal-responder takes care of the ad-hoc operator UX (`celilo module deploy lunacycle` from a TTY just prompts as it always did, no flag needed). The fail-fast UX `--no-interactive` provided becomes "no responder is configured" — a misconfiguration the operator will see immediately when the deploy hangs and `celilo events list-pending` shows the unanswered query.

## Per-var events

One event per missing variable, not one batched event per deploy:

- Subscribers can react to a single var without context-switching the whole deploy.
- A reply is independent — one var can be answered while another is still waiting for input.
- Retries are scoped: if a reply fails validation, only that one var re-prompts.
- The query/reply correlation in `@celilo/event-bus` is already per-event; batched would require a different shape.

Cost: more events on the bus. For a deploy with 10 missing vars, that's 10 events vs 1. Cheap — the bus is a SQLite write + a row in the events table. Negligible compared to the deploy itself.

(Cross-module ensure is the one exception: one event per `ensure`, not one per `inputs[]` entry. See the ensure section.)

## Where the prompts live in code today

| Today | Tomorrow |
|---|---|
| `apps/celilo/src/services/config-interview.ts#interviewForMissingConfig` | Emit `config.required.<module>.<key>`, await reply |
| same file `interviewForMissingSecrets` | Emit `secret.required.<module>.<key>`, await ack, re-read store |
| same file `interviewForEnsureInputs` | Emit `ensure.required.<provider>.<id>`, await reply with `values{}` |

The new helper module — `apps/celilo/src/services/bus-interview.ts` — collapses the three call sites into one shape. With no timeout and no fallback, the helper is small:

```ts
async function busInterview<TPayload, TReply>(
  type: string,
  payload: TPayload,
): Promise<TReply>;
```

It calls `bus.query(type, payload, { expect: 'first' })` and returns the reply payload. That's it. The terminal-responder is a separate subscription registered at deploy entry (when `process.stdin.isTTY`), not a fallback inside `busInterview`.

## Validation on replies

Today's clack-prompt validates inline: a `pattern` mismatch re-prompts immediately. Bus replies need the same — but since they're racing, one bad reply shouldn't reject the next responder's correct reply.

Approach: the deploy validates the winning reply against the var's `pattern` (or whatever constraints apply). If validation fails, emit a re-query with an extra `previousError` field; race resumes. The "wrong reply" responder sees the error in the next round and presumably does better.

```ts
interface ConfigRequiredPayload {
  // ...
  previousError?: string;     // present on re-emits after a failed reply
  attempt?: number;           // 1, 2, 3 — bound below
}
```

Bound retries (e.g. 3) so a misconfigured responder can't loop forever. After bound: deploy fails with a clear "responder kept replying with invalid values for X; check responder logic" error.

## Multi-select with `per_selection` follow-ups

A var with `options[]` and a `per_selection` follow-up is two prompts today. As bus events: the first reply contains the selection; the deploy emits one follow-up `config.required.<module>.<follow-up-key>` event per selected option. Each follow-up is its own race. Same per-var principle.

## Hot-config

Subscribers see all events from the moment they subscribe — no replay of prior events. So a deploy that emitted a query before any responder existed will sit pending until a responder comes online and the deploy re-emits (which it doesn't — events don't get re-emitted on subscriber-online).

This is the right semantics: an operator who started a deploy with no responder configured sees it hang, fixes the responder, and either kills + retries the deploy OR uses `celilo events respond` to manually answer the pending queries. The responder seeing "old" pending queries is fine — the bus library's `pendingDeliveries` query covers this; a responder can be written to look at pending events too, not just live ones.

## Responder shapes

v1 ships **the Claude subagent** and **the terminal-responder built into deploy**. The autoresponder daemon comes when there's a real unattended-CI use case.

### Terminal-responder (built into `celilo module deploy`)

When `process.stdin.isTTY`, the deploy registers a transient subscription on `config.required.*`, `secret.required.*`, and `ensure.required.*`. For each event:

1. Open a clack-prompts dialog with the prompt text.
2. Between input frames, poll `bus.recentEvents({ type: 'reply.<query-id>', limit: 1 })` (or whatever the bus's "is this query answered" check resolves to).
3. If a reply landed *not from this terminal*: close the dialog, print `[answered by <responder-id>: <value>]`, move on.
4. If the user submits: call `bus.reply(...)`. If first-reply-wins says we won, great. If not, print the `[answered by …]` line.

### `celilo-config-responder` Claude subagent

Lives at `~/.claude/agents/celilo-config-responder.md`. Subscribes to `config.required.*`, `secret.required.*`, `ensure.required.*`. For each event, decides whether to answer based on context — manifest defaults, prior deploys' values, user's stated intent in the conversation. Calls `event-bus reply <query-id> '<json>'` to respond.

For secrets, the subagent checks with the user before generating/setting a value — explicit confirmation before invoking `celilo module secret set`. Same pattern as the cele2e-runner subagent: small focused responsibility, pairs naturally with other subagents.

### `celilo events respond` CLI

For humans at a different terminal who want to drive a deploy in shell A from shell B. Same code as terminal-responder, different entry point. Lists pending query events, prompts the operator per row, replies.

```
$ celilo events respond
Pending queries:
  [1] config.required.lunacycle.domain  (string, required)
      The domain LunaCycle registers on…
  [2] config.required.caddy.acme_email  (string, required)

> 1
domain: example.net  ↵
✓ Replied (you won the race).
> q
```

## Concrete change set

| File | Change |
|---|---|
| `apps/celilo/src/services/bus-interview.ts` (new) | `busInterview` helper; event-name + payload type definitions |
| `apps/celilo/src/services/terminal-responder.ts` (new) | The deploy-time TTY responder. Same module reused by the `events respond` CLI command |
| `apps/celilo/src/services/config-interview.ts` | Replace each clack-prompt call with `busInterview(...)`; remove the noInteractive branches |
| `apps/celilo/src/services/module-deploy.ts` | Register terminal-responder when `stdin.isTTY`; drop `noInteractive` from `DeployOptions` and downstream |
| `apps/celilo/src/cli/commands/module-deploy.ts` | Drop `--no-interactive` flag parsing |
| `apps/celilo/src/cli/command-registry.ts` | Drop `--no-interactive` flag declaration |
| `apps/celilo/src/cli/commands/events.ts` | New `respond` subcommand (~80 LOC, mostly UI; logic shared with terminal-responder) |
| `apps/celilo/src/cli/index.ts` | Wire `events respond` |
| `~/.claude/agents/celilo-config-responder.md` (new) | Subagent definition |
| Test files referencing `--no-interactive` | Remove flag, add a responder fixture |
| `packages/e2e/src/types.ts` and `container-manager.ts` | Add `net.busResponder({ config, secrets })` fixture |

Estimated total: ~700 LOC of celilo + ~80 of CLI + an agent definition. Test refactor is mechanical but touches every e2e test.

## Test migration

Before:

```ts
await net.celilo(`module config set namecheap domains '["iamtheinternet.org"]'`);
await net.celilo(`module secret set namecheap ddns_passwords '{"iamtheinternet.org":"test123"}'`);
await net.celilo('module deploy namecheap --no-interactive');
```

After:

```ts
const responder = net.busResponder({
  config: {
    'namecheap.domains': ['iamtheinternet.org'],
  },
  secrets: {
    'namecheap.ddns_passwords': { 'iamtheinternet.org': 'test123' },
  },
});
await net.celilo('module deploy namecheap');
await responder.close();
```

The responder fixture subscribes to `config.required.*` and `secret.required.*`, replies from the test's static map, **errors loudly if it sees a request not in the map**. Catches "test sets up X but deploy needs Y" mismatches at the moment of mismatch instead of producing a cascaded "missing config" error 5 minutes into the run.

For `secret.required.*` events, the responder calls `module secret set <module> <key> <value>` out-of-band (per the 4-step flow), then replies with the ack.

## Open questions

1. **Responder identity convention.** The doc proposes free-form strings in `emittedBy` (`"claude-config-responder"`, `"terminal:tty3"`). Worth formalizing into a small enum so tooling can rely on it? Probably yes, but as a follow-up.
2. **Validation re-emit retry bound.** 3 attempts is a guess. Worth wiring as a manifest-level setting per var? Probably overkill for v1.
3. **Multi-select per-selection cardinality.** If a var declares `options:[a,b,c]` and the user selects all three, that's 3 follow-up events fired in sequence. Ordering: emit them all in parallel and race each, OR emit serially and wait for each? Parallel is faster and the bus handles it; serial is simpler but slower. Lean parallel. Will revisit if a real follow-up flow has cross-dependencies.
4. **Tests with no responder.** A test that forgets to install a `busResponder` fixture would hang forever. The test runner should detect this — maybe a test-level wrapper that fails the test if a `config.required.*` event has been pending for > N seconds, with a clear error pointing at the missing fixture. Real ergonomics issue, worth solving in the test harness.

## Verification

1. **Unit**: `busInterview` calls `bus.query` and returns the reply payload. No fallback, no timeout, just the round-trip.
2. **Integration**: spawn a fake deploy that emits `config.required.lunacycle.domain`; spawn a responder that listens + replies; assert the deploy gets the value. Cover both single-responder and multi-responder-race cases (two responders compete; first-reply-wins; loser sees the query is no longer pending).
3. **Integration — terminal abandons on other-responder-wins**: spawn deploy at a fake TTY; spawn an autoresponder; assert the terminal prompt closes with `[answered by …]` when the autoresponder wins.
4. **Integration — secret out-of-band**: deploy emits `secret.required.<m>.<k>`; responder calls `module secret set` then replies acknowledged; deploy reads the new secret value and continues.
5. **End-to-end**: replaces existing `full-stack-pipeline.test.ts` patterns. Test fixture creates a `busResponder` with the config map; deploy completes without `--no-interactive` and without explicit `module config set` calls.
6. **Test-fixture safety net**: test that forgets to install a responder hangs; test runner detects the unanswered query and fails the test with a clear "no responder configured for `config.required.<m>.<k>`" error.
7. **Validation re-emit**: responder replies with a value that fails the var's `pattern`; assert the deploy re-emits with `previousError`; assert it bounds to 3 attempts before failing.

## Recommendation

Staged rollout, narrow to wide:

1. **Helper + first call site**: `bus-interview.ts` with `busInterview`. Wire into `interviewForMissingConfig` only. Add the `terminal-responder` for ad-hoc TTY use. Confirm end-to-end with a manual test (deploy a module from one terminal, reply from `celilo events respond` in another).
2. **Test fixture**: add `net.busResponder({ config, secrets })` to `@celilo/e2e`. Migrate one e2e test (e.g. namecheap-only) off `--no-interactive`. Validate it still passes.
3. **Wire secret + ensure**: extend `busInterview` callsites to `interviewForMissingSecrets` and `interviewForEnsureInputs`. Add the out-of-band `module secret set` flow.
4. **Drop `--no-interactive`** once all three paths flow through the bus and all tests have responder fixtures.
5. **Claude subagent**: write `~/.claude/agents/celilo-config-responder.md`. It just calls the same CLI primitives a human would.
6. **Polish**: validation re-emit, test-runner safety net for missing fixtures, responder-identity enum.

The `--no-interactive` removal is intentionally late: ripping the existing escape hatch before the bus path is proven against real deploys would leave operators stranded. With staged rollout, no deploy is ever without an answer path.
