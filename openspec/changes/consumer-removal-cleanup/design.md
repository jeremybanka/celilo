## Context

A capability is a two-sided arrangement. The consumer asks, the provider mints
something on its behalf, and the minted thing lives in the provider's world: a
site block in caddy's Caddyfile, a DNAT rule in the iptables ruleset, an OIDC
client at authentik, a registered runner at forgejo. celilo tracks the
arrangement in the middle — `web_routes`, `port_forwards`, `trusted_sources`,
`dns_registrations` are all core tables written framework-side, because the
capability-loader is the only layer that knows both ends.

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

Three facts make the fix small. `services/remove-guard.ts:78` already derives
"who consumes capability X" from manifests — the primitive is half-built, used
only to refuse removals. `hooks/run-named-hook.ts:104` already refuses
non-lifecycle hooks on a PAUSED module. And the consumer's id already reaches
every capability call — `CapabilityFactoryContext.consumerModuleId`, shipped in
`@celilo/capabilities` 1.5.0 — so the hard part of attributing minted state is
done. What is missing is one store that never recorded it (D5a) and anyone to
tell the provider the consumer is leaving.

## Goals / Non-Goals

**Goals**

- One generic path: for every capability the departing module consumed, the
  provider gets told and withdraws its own state.
- Withdrawal is the provider's job, exclusively. The consumer-facing capability
  surface loses its withdrawal methods.
- A consumer's registrations are a declared set, so dropping one removes it —
  change-time cleanup, not only removal-time (celilo#855).
- A failed withdrawal never blocks the removal, and never passes unrecorded.
- `web-route-cleanup.ts` and its by-name call from core are deleted.
- Every provider that mints per-consumer state gets the hook, in this change.

**Non-Goals**

- The wider barrier audit (celilo#846) — a separate agent owns it.
- Retro-cleaning state already orphaned by past removals. There is no record of
  it; that is the whole complaint.
- Anything under `modules/wireguard-manager/` or `modules/caddy-internal/`,
  including the `control_plane_vpn` provider.

## Decisions

### D1: `on_consumer_removed`, dispatched once per provider, carrying only `consumer`

The name follows the `on_*` family already in the contract (`on_install`,
`on_uninstall`, `on_system_event`, `on_backup`) — all "something happened,
react", which is exactly this.

One framework-injected input: **`consumer`**, the departing module's id. No
outputs.

The hook does *not* receive the list of capabilities that consumer used. An
earlier draft passed one, and it was a smell: if a provider cannot answer "what
do I hold for this module" without being told, the defect is that the consumer's
id was never recorded at the point of the call — which is D2, and the right place
to fix it. Told-at-removal-time is a workaround for not-recorded-at-mint-time.

**Once per provider, not once per capability.** A provider can hold two
capabilities one consumer used; dispatching per capability would run the same
withdrawal twice.

### D2: Every capability call carries the consumer's id — and half of this already exists

This is the foundation the rest of the change stands on, and **most of it is
already built. Do not build it again.**

`CapabilityFactoryContext.consumerModuleId: string` shipped in
`@celilo/capabilities` 1.5.0 and is on `main`
(`packages/capabilities/src/define-capability-function.ts:94`) — required, not
optional, empty string when the provider runs its own hook.
`loadCapabilityFunctions` already threads it, in three places
(`capability-loader.ts:301`, `:339`, `:1045`). It was added so a module-provided
capability could scope per-consumer state at all: `createPublicWeb` had always
received it as `moduleId` and compiled factories had not, which made
`unregisterRoutes()` structurally impossible.

Verified against `origin/main` rather than taken on report. An earlier draft of
this design proposed adding it, on the strength of reading a worktree that was 19
commits behind.

So a provider minting state in *its own* world — authentik's OIDC client,
forgejo's runner registration — can already name it after the consumer and find it
again. What this change adds is the other half:

**Every framework-injected store stamps it, by construction**, so a provider
cannot forget to. `TrustedSourceStore` already does (`trusted_sources.registered_by`,
`schema.ts:631`). `PortForwardStore` is the gap — `port_forwards` on `main` still
has no owner column at all, which is D5(a).

The rule the two halves share: the store stamps, the provider never supplies, so a
registration cannot be attributed to the wrong module.

### D3: A capability has many providers; all are told, and the chain must refcount

`capabilities` has no uniqueness on the name — `firewall` deliberately has several
rows (an edge provider plus inner layers) and `capability-loader` reads them all.
So provider resolution is one-to-many: notify every provider row for every
consumed capability, deduplicated to one dispatch per module (D1).

**The chain is where this gets dangerous.** Telling greenwave or axon that a web
app is gone must not withdraw an edge forward another consumer still needs. That
is not hypothetical and the fix is D4/D5, not vigilance in each provider: the
withdrawal is a converge over *rows this consumer no longer owns*, so a forward
another consumer still owns is still rendered. It survives because someone still
claims it, not because a provider remembered to check.

### D4: The hook converges as if the consumer were already gone; core deletes afterwards

**Core mutates nothing before dispatching.** The hook is handed the consumer's id
and computes its provider's desired state *excluding* that consumer — caddy renders
from `getAllRoutes()` minus that module, iptables renders from the forwards that
module no longer owns. The row deletion happens after, and mostly already happens
via the FK cascade on `modules.id`.

The alternative — delete the rows, then ask the provider to reconcile — reads
simpler and is worse: on a failed reconcile the registry says the forward is gone
while the box still has it, a divergence with no operator-visible cause.

Corollary: no `public_web.routes_changed` event on the removal path any more.
`web-route-cleanup.ts` emitted one and waited on a `reconcile_routes` delivery
deadline that degraded to a warning; the new hook renders directly, so the render
*is* the answer.

### D5: Ownership is a SET, and a registration declares that set entire

Two halves of one principle: **the rows a consumer owns are the authoritative
statement of what that consumer wants.** The first half makes removal correct, the
second makes *change* correct, and skipping the second leaves the registry
accumulating rules nobody claims.

#### (a) The rows are per-owner

`port_forwards` gains `registered_by` — but the column alone would introduce a
bug, and it is the one D3 warns about.

`port_forwards_unique_idx` is `(firewall_ip, internal_ip, port, protocol,
ingress_ip)` with **no owner**, and `add()` delete-then-inserts on that tuple. So
today, consumer B exposing the same forward silently *replaces* consumer A's row.
Add an owner column outside the index and removing B deletes a rule A still needs.

This is the `dns_registration_consumers` lesson verbatim (`db/schema.ts:693`): a
single overwritten owner column is not a label, because what cascades on it
decides when a *live* record is forgotten, and "a set is the only model where the
row dies exactly when the last module that wants the name goes away."

So **`registered_by` joins the unique index**. Two owners of one forward are two
rows — the set, denormalised into the table that already exists rather than a
second table. One consequence to pay for: `renderRuleset` iterates forwards and
does **not** dedupe (the only `new Set` in it is on trusted subnets), so identical
rows from two owners would emit a duplicate DNAT rule. It must dedupe on the rule
tuple, with its own test.

Phase 0, so the migration is destructive and that is fine.

*Rejected:* match forwards by the departing module's system IPs. Breaks the moment
two modules share a host, and celilo co-hosts by design.

#### (b) A write declares the consumer's complete set (celilo#855)

`exposeService` upserts one tuple per port, and **nothing ever removes a forward a
consumer stopped wanting**. A module that exposed `:8080` and redeploys exposing
`:9090` keeps both — the row survives, the provider's converge faithfully renders
it, and the rule stays until someone notices by hand. Verified: `port_forwards` is
written in exactly one place (`services/port-forwards.ts`), and no deploy path
clears a module's rows before re-running `on_install`. `trusted_sources` has the
identical shape, and `wireguard`'s `client_subnet` is operator config — change it
and the old subnet keeps its reach into every zone.

This was going to be a follow-up issue. It belongs here: (a) removes
`unexposeService` from the consumer surface (D11), which closes the door on fixing
this by asking consumers to withdraw, and the fix is the same primitive as the
removal path rather than a second mechanism that can disagree with it.

So a consumer's write **replaces** its own rows rather than adding to them:

- `exposeService({ internalIp, ports, protocol, ingressIp })` means "these are all
  my forwards for this target", replacing the consumer's rows for
  `(internalIp, protocol, ingressIp)`. The signature does not change — it already
  takes a list of ports — only the semantics, and they become the ones the name
  already implies.
- `registerTrustedSource` changes to take `subnets: string[]` and replaces the
  consumer's set for that firewall. Cheap: there is exactly one consumer caller in
  the tree, `wireguard/scripts/on_install.ts:371`.

Removal is then the same operation with an empty set, which is precisely what
`on_consumer_removed` converges to. One primitive, two callers.

**The residual gap, named rather than hidden.** A consumer that stops exposing a
target *entirely* — its `internalIp` changes, or it drops a host — leaves rows for
the old target, because no call arrives to declare that target's set empty. It is
strictly smaller than today's leak and it is bounded: the rows die on removal, and
a redeploy onto a new host is the only way to reach it. Closing it needs a sweep
against `getModuleSystems`, which is not obviously worth its own failure mode.
Left as a `ponytail:` comment on the store naming the ceiling.

### D6: A failed withdrawal never blocks the removal; the PROVIDER is marked ERROR

**This reverses the semantics the change was briefed with** (they said a failed
cleanup blocks the removal, and a paused provider was the escape hatch). Recorded
here because a reversal that is not written down is how a design silently drifts.
Operator's decision, in his words: *"if the provider throws, the consuming package
still gets uninstalled"*; *"if the provider ERRORed on an uninstall, then THAT
PROVIDER is in an error state and not the module that was being uninstalled"*.

The principle survives and only the mechanism changes. Orphaned state is still
never created *silently* — the record is now an ERRORed provider rather than a
refused removal. Blocking had a real cost this avoids: one unreachable provider
wedges every removal in the fleet.

**Why ERROR on the provider is the right flag, and not something narrower.** The
hook is a full converge (D4). A failure does not mean "it failed to forget one
thing" — it may mean the provider re-rendered its ruleset without the departing
consumer *and* without everything else. As the operator put it: *"we can't really
assume we know what happened in the uninstall."* ERROR is the honest label for a
provider whose state is now unknown, and it is not decorative:
`services/audit/undeployed-modules.ts:42` already turns it into a
`blocked`-severity `system audit` finding. Nothing refuses to *use* an ERRORed
module — `capability-loader` reads only the capabilities table — so the provider
keeps serving while carrying the flag, which is the wanted behaviour.

`errorMessage` records the departing consumer and the raw hook error. The audit
finding is extended to surface `errorMessage`, because its current hardcoded
headline ("previous deploy failed") would otherwise be a false statement about
what happened.

Consequences that fall out: `--force` has nothing to bypass, so D8 of the earlier
draft is gone. The paused skip (D7) survives but is no longer an escape hatch —
with no blocking there is nothing to escape.

### D7: A paused provider is skipped, and it costs nothing

`run-named-hook.ts:103` exempts only `on_install` and `on_uninstall` from the
PAUSED refusal. `on_consumer_removed` **must not** join that list: leaving it out
is the whole implementation, and the hook returns `{ success: true, skippedPaused:
true }` with no work done.

Reported, not silent: one `log.warn` naming the provider and the consumer whose
state it is keeping. Unlike a failure this does not mark the provider ERROR —
nothing was attempted, so nothing is unknown.

### D8: Providers in a pre-deploy state are skipped

Capabilities are registered at **import**, not deploy (`module/import.ts:667`), so
the `capabilities` table routinely names providers that were never deployed. Skip
them, using `remove-guard.ts`'s exact `deployed` predicate (`state ∉ {IMPORTED,
VALIDATED, CONFIGURED}`) — the guard already refuses to count them as dependents,
so the guard and the cleanup keep one definition of a live provider.

Honest limit: a *systemless* provider (namecheap) runs its capability code
in-process on celilo-mgr and can mint state before it is ever deployed, so the
skip is not airtight. Bounded to the import-to-deploy window.

### D9: One `HOOK_NAMES` list; the other three are deleted (celilo#821)

A hook name lives in four hand-maintained places, they say "must stay in sync",
nothing checks it, and three have already diverged. **Four lists is the defect**,
and a test asserting the four agree just makes the bad shape permanent and
supervised — worse, grandfathering today's drift to get the test green encodes it
as intent, which is exactly what celilo#821 warns against.

The fix deletes code instead:

```ts
// packages/capabilities/src/types.ts
export const HOOK_NAMES = ['container_created', 'on_install', /* … */] as const;
export type HookName = (typeof HOOK_NAMES)[number];
```

`apps/celilo/src/hooks/types.ts` re-exports it. `manifest/contracts/v1.ts` is
typed `Record<HookName, HookSignature>`, so the compiler *enumerates* the names
and a missing entry is a type error. `manifest/schema.ts` builds its `hooks` block
from the array. Three lists gone, the type-checker is the gate, and no
textual-parse test is needed at all.

This forces the three divergences (`reconcile_routes`, `on_upstream_publish`,
`health_check`) to be resolved rather than blessed — celilo#821's acceptance item
1, which it says has to happen first anyway.

**Lands as its own PR, before this one**, closing celilo#821. It is separable, it
is a deletion, and this change then adds one name to one list.

### D10: Every provider that mints per-consumer state gets the hook

Not a subset. The full map, from `CAPABILITY_MODULE_MAP` cross-referenced against
every manifest's `provides` / `requires` / `optional`:

| provider | capability | withdraws on consumer removal |
|---|---|---|
| caddy | `public_web` | route rows, `/srv/www/<slug>`, the Caddyfile block |
| iptables | `firewall` | port forwards, trusted sources |
| greenwave, axon | `firewall` | edge forwards — the D3/D5 refcount case |
| authentik | `idp` | the OIDC client. Needs a new `idp` teardown method — the motivating case in celilo#847 |
| forgejo | `source_forge` | the **registered runner** (`issue_runner_token` → forgejo-runner / forgejo-builder) and `registerRepo` state. This is celilo#631, which already notes "the API exists; the capability function does not" |
| generic-cpanel-hosting-provider | `external_web` | the consumer's published docroot on the cPanel host |
| caddy-internal | `private_web` | route rows in its OWN config, `/srv/www/<slug>`, the Caddyfile block — **AMENDED, see below** |

> **AMENDMENT (post-merge): caddy-internal joins the list.**
>
> celilo#857 landed AFTER this design was approved, and it adds a provider the
> table above could not have named. `caddy-internal` provides `private_web` and
> keeps its route table in its OWN module config rather than celilo's
> `web_routes` — deliberately (celilo#846), because the public caddy derives its
> served hostnames from every row of that table, so a private route stored there
> would be picked up and served publicly.
>
> That storage choice is exactly why it needs the hook: no core cleanup can see
> those routes, so only this module can withdraw them. Its `unregisterRoutes()`
> was already scoped by `consumerModuleId`, so the provider side was a short hop
> — the method is renamed `withdrawConsumer()`, taken off `PrivateWebCapability`
> (D11), and called from its own `on_consumer_removed`.
>
> The change's Non-Goals excluded `modules/caddy-internal/` because another agent
> was working there at the time. That work has merged; the operator confirmed the
> exclusion is lifted.

Verified to need **nothing**, rather than assumed:

- **namecheap / `dns_registrar`** — the consumer set cascades, and
  `services/dns-registrations.ts:52` already prunes registrations left with zero
  consumers on read. The remote record cannot be deleted (no Namecheap DDNS delete
  API, `schema.ts:661`). Nothing left for a hook to do.
- **knot-unbound-internal, technitium / `dns_internal`** — no hook needed, but
  **the reason given here was wrong**, and correcting it matters more than the
  conclusion does.
  >
  > **AMENDMENT (post-merge): the stated reason is wrong; the conclusion holds.**
  >
  > This said the `system.destroyed` path covers it. That path covers per-SYSTEM
  > records. caddy-internal registers records for its own configured
  > `hostnames` (`scripts/setup-network.ts:69`), which are consumer-minted FQDNs
  > that `system.destroyed` does not touch — so the stated reason does not
  > support the conclusion.
  >
  > The conclusion survives on a different fact: caddy-internal deletes those
  > records itself, in its own `on_uninstall`
  > (`scripts/teardown.ts:39`), and they are its OWN ingress names rather than
  > anything minted on another module's behalf. Nothing is orphaned today, and
  > adding a provider hook would duplicate a deletion that already works —
  > which D12 explicitly warns against. Operator's call, taken with these facts
  > in front of him.
- **greenwave, axon, knot-unbound-internal, technitium / `dhcp_server`** — consumed
  optionally, and nothing is minted per consumer.
- **signal / `notification`**, **celilo-registry / `registry_publish`** — no module
  declares either as a dependency; nothing per-consumer exists.

A provider needing nothing declares no hook, `runNamedHook` returns `notDefined`,
and the dispatch succeeds.

### D11: Withdrawal comes off the consumer-facing capability surface

The operator's question — *"I'm not sure why firewall offers that function"* — has
a clean answer: after this change nothing calls it.

Every consumer-side caller of `firewall.unexposeService`,
`firewall.withdrawTrustedSource` and `public_web.unregister_routes` is one of the
five teardown scripts D12 deletes. Checked across `modules/`, `apps/celilo/src`
and `packages/`: the remaining hits are the provider-side *implementations*, the
`private_web` sibling (celilo#840, not landed), and comments.

So the methods are removed from `FirewallCapability` and `PublicWebCapability`.
The implementations stay, demoted to internal functions the provider's own
`on_consumer_removed` calls.

> **AMENDMENT (post-merge): `PrivateWebCapability.unregisterRoutes` goes too.**
>
> Same rule, same reason, on the sibling capability celilo#857 added after this
> was approved. Leaving it would make `private_web` the one ingress where a
> consumer withdraws its own routes — and since the provider now also withdraws
> them on removal, the withdrawal would run twice, which is the thing D12 exists
> to prevent. `wireguard-manager` consumes `private_web` and never called it, so
> nothing outside this change breaks. A consumer can *acquire* state and never withdraw it;
withdrawal is the provider's, which is the rule stated as a type rather than as
prose nobody reads.

`supportsTrustedSources()` / `requireTrustedSources()` keep working — they probe
`registerTrustedSource`, not the withdrawal.

### D12: The five self-cleaning consumers lose their capability calls

Five modules currently reach into a provider and withdraw their own state from
their own teardown script — the departing module telling the firewall to forget
it. Under the rule above that is the provider's job, so **the calls are deleted**
from these five. Leaving them would run every withdrawal twice.

| module | script | calls deleted | moves to |
|---|---|---|---|
| `wireguard` | `on_uninstall.ts` | `firewall.withdrawTrustedSource`, `firewall.unexposeService` | iptables |
| `caddy` | `teardown.ts` | `firewall.unexposeService` (its own 80/443) | iptables |
| `forgejo` | `teardown.ts` | `firewall.unexposeService`, `public_web.unregister_routes` | iptables + caddy |
| `authentik` | `teardown.ts` | `public_web.unregister_routes` | caddy |
| `npm-cache-node` | `teardown.ts` | `public_web.unregister_routes` | caddy |
| `hello-private-foo` | `withdraw.ts` | `private_web.unregisterRoutes`, `public_web.unregister_routes` | caddy-internal + caddy — **AMENDED** |
| `hello-private-bar` | `withdraw.ts` | `private_web.unregisterRoutes`, `public_web.unregister_routes` | caddy-internal + caddy — **AMENDED** |

> **AMENDMENT (post-merge): the five are seven.**
>
> celilo#857 added two `private_web` consumers whose `withdraw.ts` calls BOTH
> withdrawal methods (`private_web ?? public_web`). They are not optional to
> touch: D11 deletes `unregister_routes` from `PublicWebCapability`, so these
> hooks would not compile — which is the migration-cannot-be-half-done property
> below, working as intended.
>
> Their teardowns did nothing else, so the hooks are deleted outright rather than
> emptied. The same turned out to be true of `forgejo`, `authentik` and
> `npm-cache-node`: each `on_uninstall` existed only to withdraw, so each file
> and its `on_uninstall` manifest entry are gone. `wireguard` and `caddy` keep
> theirs, which still do real work.

Each keeps everything else its teardown does. `wireguard`'s hook is left with only
its "the interface stays running, it is the recovery path" logic, which is
correct and unrelated.

Because D11 deletes the methods from the interface, this migration cannot be half
done: a teardown that still calls one will not compile.

### D13: Dispatch continues past a failure

Sequential, deterministic order (sorted by provider module id), and **every
provider is told even if an earlier one failed**. Operator's decision: *"any
provider that errors is errored but that doesn't affect other providers from also
uninstalling."*

The earlier draft stopped at the first failure to minimise partial application.
That is the wrong trade once removal no longer blocks (D6): stopping early leaves
*more* providers holding state for a module that is about to disappear, which is
the failure this change exists to fix. Each failure is independently recorded on
its own provider.

## Risks / Trade-offs

**Declarative writes can withdraw more than intended.** D5(b) means a consumer
calling `exposeService` with a *shorter* port list silently drops the rest. That is
the point, but it makes a buggy `on_install` able to un-expose its own service
rather than merely fail to expose it. Mitigated by the replace being scoped to
`(consumer, internalIp, protocol, ingressIp)` — a consumer can only ever withdraw
its own rows for a target it is actively naming.

**A provider marked ERROR keeps serving.** Intentional (D6), but it means an
operator can miss it if they never run `system audit`. Mitigated by the audit
finding being `blocked` severity.

**The transition window.** A celilo that dispatches the hook will meet consumers
still carrying the old self-cleaning teardown, and both will run. Every one of
those operations is idempotent by contract — but **task 5.0 verifies that against
the implementations rather than the doc comments**, because that claim is load
bearing and unverified.

## Implementation Plan

**0. celilo#821 first, as its own PR (D9)**

0.1 One `HOOK_NAMES` tuple in `@celilo/capabilities`; derive the type, the
    contract table (`Record<HookName, …>`), and the Zod block from it.
0.2 Delete the other three lists; resolve the three divergences.
0.3 Prove it: adding a name to the contract table without the tuple is a type
    error. Close celilo#821.

> **AMENDMENT (post-merge): there is a FIFTH list, and the compiler cannot see it.**
>
> celilo#821 merged and `HOOK_NAMES` is one list, as D9 says. But
> `schemas/module-manifest.schema.json` enumerates every hook name as an explicit
> property under `hooks` with `additionalProperties: false`, nothing derives it
> from `HOOK_NAMES`, and nothing compares the two. So adding a hook name is TWO
> edits, and the second one the type-checker cannot demand.
>
> The failure is nastier than a missing name: the local `celilo module check`
> validates with Zod and passes, while CI validates against the JSON Schema and
> fails with `must NOT have additional properties`. Neither message mentions the
> other validator. `on_consumer_removed` is hand-added there, alongside the
> others.
>
> Tracked as celilo#863 (generate that block from `HOOK_NAMES`; make `module
> check` run what CI runs). Deliberately NOT fixed here — it is a separate defect
> with its own gate.

**1. Consumer identity (D2)**

1.1 **Nothing to do** — `CapabilityFactoryContext.consumerModuleId` already exists
    and is already threaded (D2). Confirm against `main` before touching it.
1.2 `port_forwards.registered_by`, in the unique index (D5a), + migration.
1.3 `PortForwardStore.list()` carries it; the write does not accept it.
1.4 `renderRuleset` dedupes on the rule tuple, with its own test.
1.5 Inject a `port_forwards` read view into the firewall provider's own hooks,
    symmetric with the `web_routes` view at `capability-loader.ts:566`.
1.6 **Declarative writes (D5b, celilo#855):** `PortForwardStore.add` becomes
    `replace(firewallIp, { internalIp, protocol, ingressIp }, ports[])`, scoped to
    the consumer; same for `TrustedSourceStore`. `registerTrustedSource` takes
    `subnets: string[]`; update its one caller,
    `wireguard/scripts/on_install.ts:371`. `ponytail:` comment on the store naming
    the residual gap.

**2. The hook + dispatch (D1, D3, D4, D6, D7, D8, D13)**

2.1 Add `on_consumer_removed` to the (now single) hook list.
2.2 New `services/consumer-cleanup.ts`, split plan/execute (Rule 10.4):
    - `planConsumerCleanup(manifest, providerRows, moduleStates)` — **pure**.
      Returns `Array<{ providerId, skip?: 'paused' | 'not-deployed' }>`, sorted.
    - `runConsumerCleanup(plan, db, logger)` — dispatches via `runNamedHook`,
      continues past failures, marks each failing provider ERROR, returns
      `{ notified, skipped, failures }`.
2.3 Call it in `performModuleRemove` where `cleanupWebRoutesForModule` is called
    now — after `on_uninstall`, before `terraform destroy`.
2.4 Extend `audit/undeployed-modules.ts` to surface `errorMessage` (D6).
2.5 Delete `services/web-route-cleanup.ts`, its test, and the import.

**3. Remove withdrawal from the capability surface (D11)**

3.1 Drop `unexposeService`, `withdrawTrustedSource` from `FirewallCapability`;
    drop `unregister_routes` from `PublicWebCapability`.
3.2 Demote the implementations to provider-internal functions.

**4. The providers (D10)**

4.1 caddy, iptables, greenwave, axon — converge excluding the consumer.
4.2 authentik — new `idp` teardown method + hook.
4.3 forgejo — runner deregistration (closes/overlaps celilo#631).
4.4 generic-cpanel-hosting-provider — remove the consumer's docroot.
4.5 caddy-internal — converge excluding the consumer (amended D10).
4.6 Every touched module bumps `manifest.yml#version` (patch).

> **AMENDMENT (post-merge): 4.3 needed a contract change this design did not decide.**
>
> "forgejo — runner deregistration" assumed forgejo could find a departing
> module's runner. It cannot. `issue_runner_token` mints a token that is
> per-SCOPE and rotating — two modules registering at the same org share it — and
> the runner then registers ITSELF under a name from operator config that never
> reaches the forge as anything attributable. The runner list API returns id,
> name, labels and status, and nothing about who asked. So a hook told
> "forgejo-runner is leaving" can see the runners at that scope and cannot tell
> which is its.
>
> Every other provider here attributes at mint time (D2). This one could not,
> because the minted thing is a shared token rather than the runner. Put to the
> operator with three options; he chose to extend the contract:
> `IssueRunnerTokenRequest` gains a required `runnerName`, forgejo records
> `(consumer → runner name)` in its own module config, and the hook deregisters
> by name. `forgejo-runner`, `forgejo-builder` and `source-forge-probe` pass it.
>
> celilo#632 supersedes this: Forgejo 15's `POST .../actions/runners` returns a
> revocable runner id directly, at which point the ledger can go. Deliberately
> not folded in here — it is a version-gated rewrite of the registration path.

**5. The five consumers (D12)**

5.0 First, verify each withdrawal really is idempotent — read the provider
    implementation, do not trust the doc comment. If one is not, fix it here.
5.1 Delete the capability calls; keep everything else those teardowns do.

**6. Gates**

6.1 The recurrence gate (below).
6.2 `CELILO_SUBSYSTEMS.md` — the new hook and the removal-path change.
6.3 Changesets: `@celilo/cli` and `@celilo/capabilities` — **major**, since D11
    removes methods from a published interface.
6.4 Close celilo#855 and celilo#821; note the celilo#631 overlap on that issue.

## Testing Strategy

**Unit**

`services/consumer-cleanup.test.ts` against the pure `planConsumerCleanup`:
`requires` ∪ `optional` both collected; two providers of one capability → two
entries; one provider of two consumed capabilities → **one** entry; PAUSED →
`skip: 'paused'`; IMPORTED → `skip: 'not-deployed'`; requires nothing → empty plan.

`port-forwards.test.ts`: `registered_by` is stamped from the consumer and cannot
be overridden by a caller; **two consumers exposing the same forward produce two
rows, and withdrawing one leaves the rule rendered** (the D5a refcount case, which
is the bug most likely to ship silently); **re-exposing with a shorter port list
drops the ports left out, and touches no other consumer's rows** (D5b); the same
pair for `trusted_sources`.

`ruleset-renderer.test.ts`: duplicate rows from two owners render one DNAT rule.

**Integration — the recurrence gate**

Fixtures under `test-fixtures/modules/`, following the existing
`ensure-test-provider` / `ensure-test-consumer` pair: `cleanup-test-provider`
declares `on_consumer_removed` and that hook **unconditionally throws**;
`cleanup-test-consumer` requires the capability. One `CLIContext`:

1. Import both, mark the provider deployed.
2. `module remove cleanup-test-consumer` → **succeeds** (D6).
3. The consumer is gone from `module list`.
4. The **provider** is `ERROR`, and its `errorMessage` names the consumer.
5. With a second, healthy provider also in the plan: it still ran (D13).
6. Paused provider variant → skipped, warned, and **not** marked ERROR (D7).

**Prove the gate fails (Rule 7.6).** Swallow the hook error in
`runConsumerCleanup` and confirm 4 and 5 go red; paste the observed output into
the PR. This gate asserts a *recording*, the shape most likely to pass because
nothing ran.

**e2e — two existing suites already assert the real outcome**

- `modules/caddy/e2e/caddy-uninstall.test.ts` pre-asserts the DNAT rules exist,
  removes caddy, asserts they are gone. After D12 that withdrawal is iptables'
  work — if the migration is wrong, this goes red on real iptables output.
- `modules/wireguard/e2e/wireguard-deploy.test.ts:379` removes wireguard. Extend
  it with the assertion caddy's already has: wireguard's UDP DNAT and its
  trusted-source rule are gone from `fw-main` afterwards.

Both need `cele2e build-infra` (workspace package sources change).

## Critical Files

**Core dispatch**
- `apps/celilo/src/cli/commands/module-remove.ts` — the call site (`:254`)
- `apps/celilo/src/services/consumer-cleanup.ts` — **new**; plan + execute
- `apps/celilo/src/services/web-route-cleanup.ts` + `.test.ts` — **deleted**
- `apps/celilo/src/services/remove-guard.ts` — `paused` / `deployed` predicates
- `apps/celilo/src/hooks/run-named-hook.ts:103` — `LIFECYCLE_HOOKS` must NOT gain
  the new name (D7)
- `apps/celilo/src/services/audit/undeployed-modules.ts:42` — surface `errorMessage`

**Hook names (D9, separate PR)**
- `packages/capabilities/src/types.ts` — `HOOK_NAMES`, the one list
- `apps/celilo/src/hooks/types.ts`, `manifest/contracts/v1.ts`,
  `manifest/schema.ts` — derive, stop declaring

**Consumer identity (D2, D5)**
- `apps/celilo/src/hooks/capability-loader.ts` — already stamps `consumerModuleId`
  (`:301`, `:339`, `:1045`); `:566` is the provider read-view precedent
- `packages/capabilities/src/define-capability-function.ts:94` — `consumerModuleId`,
  shipped in 1.5.0; read it before proposing to add it
- `packages/capabilities/src/firewall.ts` — `PortForward`, `PortForwardStore`,
  and the D11 removals
- `packages/capabilities/src/public-web.ts:211` — the D11 removal
- `apps/celilo/src/db/schema.ts` `port_forwards` + migration
- `apps/celilo/src/services/port-forwards.ts`
- `modules/iptables/scripts/ruleset-renderer.ts` — dedupe

**Providers** — `caddy`, `iptables`, `greenwave`, `axon`, `authentik`, `forgejo`,
`generic-cpanel-hosting-provider`

**Consumers** — `wireguard`, `caddy`, `forgejo`, `authentik`, `npm-cache-node`

## Review ledger

Every inline comment from the first review, and where it went.

| comment | resolution |
|---|---|
| "`capabilities` has a smell… the right place is all capability calls" | D1 drops the input; D2 is the fix |
| "if the provider throws, the consuming package still gets uninstalled" | D6 — reversal recorded, relayed |
| "once per provider — yes of course" | D1 unchanged |
| "watch out for the bug where notifying greenwave/axon… unless it was the last one" | D3 + D5; confirmed latent today (no owner in the unique index) |
| "great; agreed" on converge-as-if-gone | D4 unchanged |
| "EVERY capability call gets the consumer_id" | D2 |
| "agreed" on the paused skip | D7 |
| "THAT PROVIDER is in an error state" / "we can't assume we know what happened" | D6 — ERROR on the provider, with that reasoning |
| "agreed… `--no-reconcile` probably YAGNI" | dropped; moot under D6 |
| "yes, of course" on pre-deploy skip | D8 |
| "this sounds bad… this all sounds terrible… why not do this?" | D9 rewritten — one list, three deleted, #821 first |
| "nope, nope, nope" on two providers | D10 — all of them, with a verified map |
| "what does unwound mean" | D12 rewritten in plain terms |
| "wireguard doesn't call `withdrawTrustedSource`… not sure why firewall offers that function" | D11 — removed from the interface; caller check says nothing else uses it |
| "dispatch is sequential; any provider that errors is errored" | D13 reversed |
| "rather than file #855, it should be part of this plan" | D5b — folded in, issue closed as part of this change |
| wireguard-peer-authority (#470): `consumerModuleId` already shipped in 1.5.0 | D2 rewritten — verified on `origin/main`, no longer proposes building it |
| wireguard-peer-authority (#470): #840 was closed as wrong by design; use #857 | reference corrected in the proposal |
