## Context

A capability is a two-sided arrangement. The consumer asks, the provider mints
something on its behalf, and the minted thing lives in the provider's world: a
site block in caddy's Caddyfile, a DNAT rule in the iptables ruleset, an OIDC
client at authentik. celilo tracks the arrangement in the middle — `web_routes`,
`port_forwards`, `trusted_sources`, `dns_registrations` are all core tables
written framework-side, because the capability-loader is the only layer that
knows both ends.

Removal only ever touched one side of it.

```
   BEFORE                                   what actually happens

   celilo module remove <consumer>
     ├─ on_uninstall (consumer's own)        the consumer, sometimes, cleans up
     │                                       after itself — 5 modules do, by hand
     ├─ cleanupWebRoutesForModule(...)       ONE capability, called by NAME, from core
     ├─ terraform destroy
     └─ DELETE FROM modules                  FK cascade drops the registry rows

   The provider is never told. Its Caddyfile still has the block, its ruleset
   still has the DNAT, authentik still has the client. Nothing looks broken.
```

The FK cascade makes it worse rather than better: the *row* disappears, so the
provider's next converge has no way to learn the thing ever existed. The
registry goes quiet and the machine keeps serving.

Two facts make the fix small. First, `services/remove-guard.ts:78` already
derives "who consumes capability X" from manifests — the primitive is half-built,
used only to refuse removals. Second, `hooks/run-named-hook.ts:104` already
refuses non-lifecycle hooks on a PAUSED module and reports `skippedPaused`, so
the paused-provider escape hatch costs zero lines.

## Goals / Non-Goals

**Goals**

- One generic path: for every capability the departing module consumed, the
  provider gets told and withdraws its own state.
- A failed withdrawal blocks the removal. Orphaned state is never created
  silently.
- A paused provider is skipped, visibly, and that is the deliberate way an
  operator forces a removal through.
- `web-route-cleanup.ts` and its by-name call from core are deleted.
- Consumers that self-clean stop doing so, in the same change, so no withdrawal
  runs twice.

**Non-Goals**

- The wider barrier audit (celilo#846) — a separate agent owns it.
- Writing an `on_consumer_removed` for every provider in the tree. This change
  ships the mechanism plus the two providers it must (D11).
- Retro-cleaning state already orphaned by past removals. There is no record of
  it; that is the whole complaint.
- Anything under `modules/wireguard-manager/` or `modules/caddy-internal/`.

## Decisions

### D1: `on_consumer_removed`, dispatched once per provider

The name follows the `on_*` family already in the contract (`on_install`,
`on_uninstall`, `on_system_event`, `on_backup`) — those are all "something
happened, react", which is exactly this.

Inputs, framework-injected:

| input | shape | why |
|---|---|---|
| `consumer` | `string` | the departing module's id — the key everything is attributed by |
| `capabilities` | `string[]` | which of THIS provider's capabilities that module consumed |

No outputs. The hook throws on failure, per the no-surprises rule the rest of
the contract follows.

**Once per provider, not once per capability.** A module can provide two
capabilities that one consumer used (caddy provides `public_web`; a future
provider could hold two). Dispatching per capability would call the same hook
twice with the same consumer, and a hook that withdraws everything it holds for
that consumer would then run its withdrawal twice — the exact failure mode this
change exists to avoid. So the dispatch is keyed by provider and carries the
capability names as a list.

### D2: The consumer set is `requires` ∪ `optional`

Same union `remove-guard.ts` uses, for the same reason it gives: a module that
consumes a capability under `optional:` still had state minted for it. `technitium`
consumes `dhcp_server` optionally and holds real state from it.

More importantly, the guard and the cleanup must agree on what an edge is. They
are two halves of one question — "who is bound to whom" — and the last time two
definitions of that disagreed in this file, removal correctly blocked on `caddy`
and silently orphaned `technitium`'s DHCP-handed-out DNS.

### D3: A capability has many providers, and all of them are told

`capabilities` is keyed by `(module_id, capability_name)` with no uniqueness on
the name — `firewall` deliberately has several rows (the chain: an edge provider
plus inner layers), and `capability-loader.ts` reads them all. So "resolve the
provider" is one-to-many. Notify every provider row for every consumed
capability, deduplicated to one dispatch per module (D1).

### D4: The hook converges as if the consumer were already gone; core deletes afterwards

This is the load-bearing decision, and it is what makes "blocks on failure"
coherent.

**Core mutates nothing before dispatching.** The hook is handed the consumer's
id and computes its provider's desired state *excluding* that consumer — caddy
renders its Caddyfile from `getAllRoutes().filter(r => r.moduleId !== consumer)`,
iptables renders its ruleset from the forwards not registered by that consumer.
The actual row deletion happens after, and mostly already happens: the FK cascade
on `modules.id` drops `web_routes` and `dns_registration_consumers` when the
module is deleted.

The alternative — delete the rows, then ask the provider to reconcile — reads
simpler and is worse. On a failed reconcile the removal blocks (rule 1) with the
registry already saying the forward is gone while the box still has it: a
divergence with no operator-visible cause. Under D4 a failure leaves the world
byte-for-byte as it was, which is the only state from which "fix it and re-run"
is honest advice.

Corollary: no `public_web.routes_changed` event is emitted on the removal path
any more. `web-route-cleanup.ts` emitted one and waited for a `reconcile_routes`
subscription to deliver; the new hook renders directly and synchronously, so the
success of the render *is* the answer, rather than a delivery deadline that
degraded to a warning.

### D5: `port_forwards` gains `registered_by`

D4 requires each provider to attribute its registry rows to a consumer.
`web_routes` has `module_id`; `trusted_sources` has `registered_by`;
`port_forwards` has **nothing**. Under rule 3 (withdrawal is the provider's job)
the firewall cannot do its job for wireguard's forwards without it.

So `port_forwards` gets `registered_by TEXT NOT NULL`, stamped framework-side by
the store — the provider never supplies it, verbatim the rule `TrustedSourceStore`
already states, so a forward cannot be attributed to the wrong module.
`PortForward` and `PortForwardStore.list()` carry the field. Phase 0, so the
migration is destructive and that is fine.

*Rejected:* match forwards by the departing module's system IPs (celilo knows
them via `getModuleSystems`, no schema change). It breaks the moment two modules
share a host, and celilo co-hosts by design.

### D6: The paused-provider skip is free, and must stay free

`run-named-hook.ts:103` exempts only `on_install` and `on_uninstall` from the
PAUSED refusal. `on_consumer_removed` **must not** join that list: leaving it out
is what implements the operator's escape hatch, and the hook returns
`{ success: true, skippedPaused: true }` with no work done.

The skip is **reported, not silent** — one `log.warn` per skipped provider,
naming the provider and what it is keeping. An escape hatch whose use is
invisible is just a silent fallback with extra steps.

### D7: A failure blocks, and does NOT mark the module ERROR

The `on_uninstall` path marks the module ERROR on failure, and is right to: a
half-run teardown leaves state out in the world with no record of what.

This is a different situation. Nothing has been orphaned — the provider still
holds its state, the module still exists, the registry still has the rows. The
system is entirely consistent, merely not smaller. Marking it ERROR would be a
false claim about the fleet and would need a manual unstick afterwards.

So: return a failure, leave the module INSTALLED, and say exactly what happened.

```
Cannot remove 'wireguard': provider 'iptables' could not withdraw the state it
holds for it, so removing the module now would orphan that state.

  firewall — iptables: converge failed: ssh: connect to host 10.0.1.1 port 22: No route to host

Either fix the provider and re-run, or — if you accept the orphaned state —
pause it and re-run:

  celilo module pause iptables
  celilo module remove wireguard
```

### D8: `--force` does not bypass this

`--force` today means two things: skip the infrastructure-destroy confirmation,
and "I have hand-remediated a failed `on_uninstall`; drop the record". Every
scripted or e2e removal passes it — `caddy-uninstall.test.ts` and
`wireguard-deploy.test.ts` both do.

If `--force` bypassed provider cleanup, silent orphaning would be the norm for
automation again, which is precisely the failure rule 1 forbids. The escape hatch
is `pause`, which is per-provider rather than blanket, shows up in `module list`,
and is reversible.

### D9: Providers in a pre-deploy state are skipped — *asking for a nod on this one*

Capabilities are registered at **import**, not deploy (`module/import.ts:667`), so
the `capabilities` table routinely names providers that were never deployed. A
dispatch to one of those fails against a host that does not exist and would block
every removal in the test harness and in e2e.

The proposal is to skip them, using `remove-guard.ts`'s exact `deployed`
predicate (`state ∉ {IMPORTED, VALIDATED, CONFIGURED}`) — the guard already
refuses to count them as dependents, so the guard and the cleanup keep one
definition of a live provider, which is D2's argument again.

**This is the only skip not in the operator's decided semantics, so it is flagged
rather than assumed.** Its honest limit: a *systemless* provider (namecheap) runs
its capability code in-process on celilo-mgr and can mint real state before it is
ever deployed, so the skip is not airtight. The exposure is bounded to the
import-to-deploy window.

### D10: Add the fifth name to all four lists, and grandfather the drift

A hook name lives in four hand-maintained places, they say "must stay in sync",
nothing checks it, and three have already diverged (celilo#821). Adding a fifth
name to four unchecked lists is how the third divergence happened.

This change adds `on_consumer_removed` to all four **and** adds a textual-parse
test asserting they agree — precedent: `module-writes-declared-config-keys.test.ts`,
which reads a shape out of source for the same reason (the two `HookName`s are
types, so nothing can enumerate them at runtime).

The three measured divergences are listed as **GRANDFATHERED**, each pointing at
celilo#821, and explicitly *not* blessed as intentional — which is the trap #821
warns about. New names get no grandfather clause. This closes #821's acceptance
items 2 and 3 and leaves item 1 (decide which divergences are legitimate) with
its owner.

*Rejected:* wait for #821 to land first. It stalls this change on someone else's
queue, and the gate is about forty lines.

### D11: Two providers get a hook in this change; the rest keep today's behaviour

- **caddy** (`public_web`) — required, because deleting `web-route-cleanup.ts` is
  in scope and caddy has to take over what it did: rm the consumer's
  `/srv/www/<slug>` roots and re-render the Caddyfile without them.
- **iptables** (`firewall`) — required, because migrating `wireguard`'s
  self-cleaning `on_uninstall` (rule 3) makes the withdrawal iptables' job.

Every other provider declares no hook, `runNamedHook` returns `notDefined`, the
dispatch succeeds, and behaviour is exactly as it is today. That is not a
compromise on rule 1: rule 1 governs a cleanup that *fails*, not one that was
never written.

Two specific providers, since the issue names them:

- **authentik / `idp`** — the OIDC-client withdrawal is the issue's motivating
  example, and it needs an `idp` teardown surface that does not exist yet.
  Follow-up issue, filed as part of this change.
- **namecheap / `dns_registrar`** — needs nothing. The ledger's consumer set
  (`dns_registration_consumers`) already cascades so the row dies with its last
  consumer, and Namecheap DDNS has no delete API for the remote record, as
  `db/schema.ts:661` already records.

### D12: The five self-cleaning consumers are unwound in this change

| module | hook | what it withdraws today | becomes |
|---|---|---|---|
| `wireguard` | `on_uninstall.ts` | `firewall.withdrawTrustedSource`, `firewall.unexposeService` | iptables' |
| `caddy` | `teardown.ts` | `firewall.unexposeService` (its own 80/443) | iptables' |
| `forgejo` | `teardown.ts` | `firewall.unexposeService`, `public_web.unregister_routes` | iptables' + caddy's |
| `authentik` | `teardown.ts` | `public_web.unregister_routes` | caddy's |
| `npm-cache-node` | `teardown.ts` | `public_web.unregister_routes` | caddy's |

Each keeps whatever else its teardown does (caddy's is the interesting one — it
also clears its own config) and loses only the capability calls.

**The transition window is real and is survivable.** The fleet runs whatever
module version is deployed, so a celilo that dispatches the hook will meet
consumers still carrying the old self-cleaning teardown, and both will run. Every
one of these operations is idempotent by contract — `unexposeService` "may be a
no-op on providers that don't support programmatic removal", `withdrawTrustedSource`
is documented idempotent, `deleteRoutesByModule` on an empty set does nothing —
so the double withdrawal is harmless. **Each is verified in task 5.0 rather than
trusted**, and that is why the design specifies no ordering between the consumer's
`on_uninstall` and the provider dispatch.

### D13: Dispatch is sequential and stops at the first failure

With several providers, one can succeed before another fails. The removal then
blocks with caddy having already stopped serving a module that still exists.

Rather than pretend that is avoidable, minimise and report it: dispatch
sequentially in a deterministic order (sorted by provider module id), stop at the
first failure, and name in the error which providers already converged. Retry is
safe because every hook is a converge-to-desired-state (D4), not a delta.

A pre-flight that could rule out failure does not exist — the failure is a remote
SSH away.

## Implementation Plan

**1. The hook name (do this first — D10)**

1.1 Add `on_consumer_removed` to `packages/capabilities/src/types.ts` `HookName`,
    `apps/celilo/src/hooks/types.ts` `HookName`, `manifest/contracts/v1.ts`
    (with its `inputs` table), and `manifest/schema.ts`.
1.2 Write the four-list sync gate with the grandfather table (#821 acceptance 2/3).
1.3 Prove it fails: remove the name from one list, watch it go red, restore.

**2. Ownership for port forwards (D5)**

2.1 `port_forwards.registered_by` + drizzle migration (destructive; Phase 0).
2.2 `PortForward.registeredBy` in `packages/capabilities/src/firewall.ts`;
    `PortForwardStore.list()` returns it; `add()` does **not** accept it.
2.3 `services/port-forwards.ts` stamps it from the consuming module id, the way
    `services/trusted-sources.ts` already does.
2.4 Inject a read view (`capabilities.port_forwards`) into the firewall
    provider's own hooks, symmetric with the `web_routes` view at
    `capability-loader.ts:566`.

**3. The dispatch (D1–D4, D7, D9, D13)**

3.1 New `services/consumer-cleanup.ts`, split plan/execute (Rule 10.4):
    - `planConsumerCleanup(manifest, providerRows, moduleStates)` — **pure**.
      Returns `Array<{ providerId, capabilities: string[], skip?: 'paused' | 'not-deployed' }>`,
      sorted by `providerId`.
    - `runConsumerCleanup(plan, db, logger)` — dispatches via `runNamedHook`,
      stops at the first failure, returns `{ notified, skipped, failure? }`.
3.2 Extract the candidate-building loop shared with `module-remove.ts`'s guard
    block so `paused` / `deployed` have one definition.
3.3 Call it in `performModuleRemove` where `cleanupWebRoutesForModule` is called
    now — after `on_uninstall`, before `terraform destroy`. On failure return the
    D7 message and do **not** touch `modules.state`.
3.4 Delete `services/web-route-cleanup.ts`, its test, and the import.

**4. The two providers (D11)**

4.1 `modules/caddy`: `scripts/on-consumer-removed.ts` — rm each
    `/srv/www/<slug>` for the consumer's static routes, then `reconcileCaddyfile`
    over `getAllRoutes()` minus that consumer. Reuses `reconcile.ts` verbatim, so
    the deploy path and this path cannot diverge (the ISS-0032 rule).
4.2 `modules/iptables`: `scripts/on-consumer-removed.ts` — `converge()` over the
    forwards and trusted sources not registered by the consumer.
4.3 Both manifests declare the hook; both bump `manifest.yml#version` (patch).

**5. Unwind the self-cleaners (D12)**

5.0 First, verify each withdrawal really is idempotent — read the provider
    implementation, do not trust the doc comment. If one is not, fix it here.
5.1 Strip the capability calls from `wireguard`, `caddy`, `forgejo`, `authentik`,
    `npm-cache-node` teardowns; keep everything else those hooks do.
5.2 Bump each `manifest.yml#version` (patch).

**6. Gates**

6.1 The recurrence gate (Testing Strategy below).
6.2 `CELILO_SUBSYSTEMS.md` — the new hook and the removal-path change.
6.3 Changesets: `@celilo/cli` minor, `@celilo/capabilities` minor.
6.4 File the authentik `idp` follow-up (D11).

## Testing Strategy

**Unit — the plan is pure, so most of this is cheap**

`services/consumer-cleanup.test.ts` against `planConsumerCleanup`:

- `requires` ∪ `optional` are both collected (D2).
- Two providers of one capability → two entries (D3).
- One provider of two consumed capabilities → **one** entry with both names (D1).
- A PAUSED provider → `skip: 'paused'` (D6).
- An IMPORTED provider → `skip: 'not-deployed'` (D9).
- A module requiring nothing → empty plan, and therefore no dispatch at all.

Plus `port-forwards.test.ts`: `registered_by` is stamped from the consumer and
cannot be overridden by a caller (D5).

**Integration — the recurrence gate**

Two fixtures under `test-fixtures/modules/`, following the existing
`ensure-test-provider` / `ensure-test-consumer` pair:

- `cleanup-test-provider` — provides a capability, declares `on_consumer_removed`,
  and that hook **unconditionally throws**. Being the fixture that fails is its
  entire job.
- `cleanup-test-consumer` — requires that capability.

`test-integration/module/consumer-cleanup-blocks-removal.test.ts`, one `CLIContext`:

1. Import both, mark the provider deployed.
2. `module remove cleanup-test-consumer` → **fails**, error names the provider.
3. `module list` → the consumer is **still there**, and its state is not ERROR (D7).
4. `module remove cleanup-test-consumer --force` → still fails (D8).
5. `module pause cleanup-test-provider`, then remove → **succeeds**, and the
   output warns that the provider was skipped (D6).

**Prove the gate fails (Rule 7.6).** Delete the `return { success: false }` in
`performModuleRemove` and confirm steps 2–4 go red; paste the observed failure
into the PR. A gate nobody has seen fail is not a gate — and this one asserts a
*refusal*, the shape most likely to pass because the code never ran.

**e2e — no new suite needed, and that is the point**

Two existing suites already assert the real-world outcome, and both use `--force`,
so under D8 they exercise the new path:

- `modules/caddy/e2e/caddy-uninstall.test.ts` pre-asserts the DNAT rules exist,
  removes caddy, and asserts they are gone. After D12 that withdrawal is
  iptables' work — if the migration is wrong, this goes red on real iptables
  output.
- `modules/wireguard/e2e/wireguard-deploy.test.ts:379` removes wireguard with
  `--force`.

Extend the wireguard suite with the assertion caddy's already has: after removal,
wireguard's UDP DNAT and its trusted-source rule are gone from `fw-main`.

These need `cele2e build-infra` (workspace package sources change).

## Critical Files

**Core dispatch**
- `apps/celilo/src/cli/commands/module-remove.ts` — the call site (`:254`) and the
  D7 failure path
- `apps/celilo/src/services/consumer-cleanup.ts` — **new**; plan + execute
- `apps/celilo/src/services/web-route-cleanup.ts` + `.test.ts` — **deleted**
- `apps/celilo/src/services/remove-guard.ts` — the `paused` / `deployed`
  predicates, shared
- `apps/celilo/src/hooks/run-named-hook.ts` — dispatch; `LIFECYCLE_HOOKS` at `:103`
  must NOT gain the new name (D6)

**The four lists (D10)**
- `packages/capabilities/src/types.ts` — `HookName`
- `apps/celilo/src/hooks/types.ts` — `HookName`
- `apps/celilo/src/manifest/contracts/v1.ts` — signature table
- `apps/celilo/src/manifest/schema.ts` — the `hooks` block

**Ownership (D5)**
- `packages/capabilities/src/firewall.ts` — `PortForward`, `PortForwardStore`
- `apps/celilo/src/db/schema.ts` — `port_forwards` + migration
- `apps/celilo/src/services/port-forwards.ts` — stamps `registered_by`
- `apps/celilo/src/hooks/capability-loader.ts:566` — provider read-view precedent

**Modules**
- `modules/caddy/scripts/{teardown.ts,reconcile.ts}` + new hook
- `modules/iptables/scripts/{firewall-functions.ts}` + new hook
- `modules/{wireguard,forgejo,authentik,npm-cache-node}` teardowns

**Tests**
- `apps/celilo/test-fixtures/modules/cleanup-test-{provider,consumer}/` — **new**
- `modules/caddy/e2e/caddy-uninstall.test.ts`,
  `modules/wireguard/e2e/wireguard-deploy.test.ts`

## Open questions for review

1. **D9** — skipping pre-deploy providers is the one skip not in the decided
   semantics. Nod, or should a never-deployed provider block the removal too?
2. **D11** — is shipping the mechanism with only caddy and iptables acceptable,
   with authentik's `idp` withdrawal as a follow-up issue? The alternative is
   growing this change by an `idp` teardown surface.
3. **D10** — writing #821's gate here (grandfathering the three divergences)
   versus depending on #821 landing first.
