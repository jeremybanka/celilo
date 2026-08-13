## Context

See proposal.md — Why. The constraints that shape the approach:

**The guard is a pure manifest/DB check.** `module-remove.ts:76-103` reads the target's
`capabilities` rows, collects the names, and blocks if any *other installed module's*
manifest `requires` one of them. It never touches infrastructure, never asks whether a
replacement exists, and returns before `--force` is consulted. So a paused module is still a
row and still blocks — pause only unblocks anything if the guard learns to skip it.

**Capability consumption is deploy-time.** Every consumer of `firewall` / `dhcp_server`
calls it from `on_install`. The runtime hazard is a *different* set of hooks: timer- and
event-driven ones (`reconcile_routes`, `on_system_event`, `refresh_registrations`) run from
the dispatcher against celilo-mgr's module store and can call into a provider that is gone.
That asymmetry is what lets pause be cheap: quiesce the control plane, leave the data plane
alone.

**The graph already exists.** `services/update/dep-graph.ts` is pure, unit-tested, and
already used by `system audit` and `system update`. It gives `buildModuleGraph`,
`topologicalOrder`, `transitiveConsumers`, and `levelsOf`. Notably it builds edges from
`requires` **or** `optional`, which is a *wider* notion of dependency than the remove guard
uses.

**`module_operations` already exists** — durable per-module operation rows with
`operation`, `status`, `pid`, `startedAt`, `errorMessage`, deliberately not FK'd to
`modules` so they survive uninstall.

## Goals / Non-Goals

**Goals:**
- A module can be taken out of celilo's control plane and put back, without uninstalling,
  losing config/secrets, or releasing its IPAM/VMID allocation.
- Removing a capability provider is possible when its consumers are paused.
- The operator never has to hand-compute dependency order.
- A pause cannot become an invisible outage.

**Non-Goals:**
- Orchestrating the swap itself (`module replace`) — see proposal.md.
- Resolving multi-provider precedence (celilo#684). This design avoids the overlap window
  rather than fixing the race.
- Making provider-local state portable (`hook-owned-state`, celilo#679). Unpause's redeploy
  recreates it from consumers instead.
- Pausing anything finer than a module (a single hook, a single capability).

## Decisions

### D1. `PAUSED` is a real `ModuleState`, plus a `pausedAt` timestamp

**Revised after review — the first draft of this decision was wrong.** It argued that
`PAUSED` as a `ModuleState` would be lossy, because unpause would need to know which state to
restore. It would not, for the reason the operator gave: **pause is only legal from a narrow
set of source states, and unpause redeploys**, so the deploy path decides the resulting state.
There is nothing to remember.

Chosen:

- `PAUSED` added to the `ModuleState` union (currently `IMPORTED`, `VALIDATED`, `CONFIGURED`,
  `GENERATING`, `DEPLOYING`, `INSTALLED`, `VERIFIED`, `ERROR`, `UNINSTALLING`).
- `pausedAt` (timestamp, nullable) and `pauseReason` (text, nullable) alongside it, because
  the **duration** is what makes a forgotten pause detectable and a state alone cannot answer
  "how long".

No `prePauseState` column.

**Why the enum — corrected after implementation.** An earlier draft of this decision claimed
that adding a member to the `ModuleState` union would make the type-checker enumerate every
site that must now consider paused-ness, and that a `pausedAt` flag would leave them all
silently compiling. **That was wrong, and it was tested: `bun run check:typecheck` came back
clean across all 17 projects, surfacing zero sites.**

Widening a union only produces errors in three shapes — an exhaustive `switch` guarded by a
`never` assertion, a `Record<ModuleState, X>` that would now be missing a key, and an
assignment *into* the narrower type. celilo has none of those over `ModuleState`. Every state
check is a membership test (`['INSTALLED','VERIFIED'].includes(m.state)`), which stays
well-typed as the union grows. Widening a union is **not** a Rule 3.9 lever unless something
already forces exhaustiveness; there the lever is *removing* a member or a field, not adding
one.

The decision is still right, for a better reason that the hand sweep found: **all 19 state
checks are allow-lists, and allow-lists are fail-safe.** Putting `PAUSED` in `state` excludes a
paused module for free from the health runner, alerting's health-coverage,
`resyncAllSubscriptions`, fleet-checks, backup-create, system-audit, and system-update's
upgrade-eligible set; `deploy-validation.ts:327` ("is this provider deployed?") correctly
answers false. There is no deny-list check anywhere that would read a paused module as live.

A `pausedAt`-only flag would have been fail-**dangerous** by that same mechanism: `state` would
still read `INSTALLED`/`VERIFIED`, so all 19 allow-lists would have *included* a paused module,
and every exclusion would have had to be added by hand and could be forgotten one at a time.
The argument for the enum is about what an allow-list does with an unfamiliar value, not about
what the compiler notices.

⚠️ **This fail-safe property is load-bearing for the whole design.** A future deny-list check
over `state` — anything shaped "treat everything except X as live" — would silently break the
pause guarantee, because `PAUSED` would fall into the live bucket. Any new state check should
be written as an allow-list.

**Pause is only legal from a settled state.** `INSTALLED` and `VERIFIED` are pausable. The
in-flight states (`VALIDATED`, `CONFIGURED`, `GENERATING`, `DEPLOYING`, `UNINSTALLING`) and
`IMPORTED` are not — there is no deployed thing to quiesce, and pausing mid-transition would
strand the transition. This is a spec requirement, not just an implementation detail.

`ERROR` **is** pausable (decided at review). Pausing a broken module to stop alert noise while
working on it is a legitimate use, and refusing would push the operator toward silencing those
alerts by some less visible route — which is the failure mode this whole design is trying to
avoid.

*Alternative considered:* `pausedAt` as the sole source of truth with `state` untouched.
Rejected per the fail-safe argument above — it leaves `state` reading `INSTALLED`/`VERIFIED`
for a module that is not participating, so every allow-list in the tree would have counted a
paused module as live until someone amended it by hand.

### D2. Pause quiesces the control plane only; infra shutdown is opt-in

Default `module pause <id>`: stop event/timer delivery, stop health checks, suppress
alerts. The LXC keeps running.

Rationale in proposal.md — pausing `caddy` to swap the *firewall* must not take the
websites down, and it does not need to, because `caddy` does not call the firewall while
serving.

`--stop-infra` additionally stops the container. It acts ONLY on infrastructure celilo
PROVISIONED for the module — three cases:
- **celilo-provisioned LXC/VM** — stopped. celilo created it, so stopping it is within
  celilo's remit.
- **machine (machine-pool sense)** — **not applicable, by design.** Revised after review;
  the first draft said "stop the module's service, never the machine". The reason is
  OWNERSHIP, not capability: celilo *could* SSH in and stop something, but a machine is
  operator-pre-provisioned, may predate celilo, and may run work celilo has never been told
  about — not merely other celilo modules, but arbitrary operator work. Powering it off, or
  stopping services on it, reaches outside what celilo owns. Same principle as the sizing
  rule (CLAUDE.md): a module must not own a host-level fact, because the host outlives any
  one module's config. Framing it as "celilo cannot identify the service unit" would be
  wrong — that implies a capability gap where the answer is that this is not celilo's to
  stop. The safety property the first draft protected now holds a priori.
- **systemless driver** — `greenwave`, `axon`, `namecheap` declare no `requires.system`;
  they talk to a device over HTTP. Nothing to stop, reported plainly rather than as an
  error.

None of the three fails the pause. The flag is a convenience for "I actually want the box
off"; pause's real job is control-plane quiescence, and the greenwave → axon migration that
motivated this change never needs the flag at all.

*Alternative considered:* always stop the infra, matching the operator's first instinct.
Rejected on the grounds above.

### D3. The remove guard skips paused modules, and adopts the graph's definition of a dependent

Two coupled changes to the guard:

1. A paused module is not counted as a dependent. Sound because unpause cannot return it to
   service without a redeploy, and a redeploy re-resolves capabilities. The invariant is
   *"paused implies not currently bound, and guaranteed to rebind before going live"*.
2. The guard adopts `dep-graph.ts`'s definition — `requires` **or** `optional` — rather than
   `requires` alone.

(2) is a behavior change beyond the minimum, included deliberately because the two
definitions disagree *today* and the disagreement is silently harmful: `technitium` consumes
`dhcp_server` under `optional:`, so removing `greenwave` would have orphaned its
DHCP-handed-out DNS without a word, while correctly blocking on `caddy`. Fixing this while
touching the guard is cheaper than leaving two notions of "depends on" in the tree, and it
makes the guard and the cascade agree on the set — which they must, or `pause --cascade`
will pause a set the guard still rejects.

Note this makes the guard *stricter* for optional consumers (more modules must be paused)
while making it *looser* for paused ones. Both directions are intended.

*Alternative considered:* make `--force` bypass the guard. Rejected: it is the wrong
mechanism for a routine operation, gives no ordering help, and leaves consumers deployed
against a vanished provider with nothing guaranteeing a rebind.

### D4. Unpause always redeploys

Unpause runs the module's normal deploy path rather than trying to determine whether a
redeploy is needed. The redeploy *is* the rebinding mechanism and the state-recreation
mechanism, so skipping it as an optimization would defeat the purpose.

Consequences accepted: unpause is minutes per module and can fail. Therefore cascade
unpause records progress in `module_operations` and is resumable — a failure mid-cascade
leaves the remaining modules paused (safe, visible) rather than half-bound.

### D5. Cascade order comes from the existing graph, and pause is the primitive

```
  pause  --cascade <id>  →  reverse(topologicalOrder) restricted to
                            transitiveConsumers(graph, id) ∪ {id}   consumers first
  unpause --cascade <id>  →  topologicalOrder over the same set      providers first
```

Unpause must be provider-first: unpausing redeploys, a redeploy resolves capabilities, so
the provider has to be live first.

Plain `pause <id>` stays single-module, for the maintenance-window case that has nothing to
do with swapping providers.

Per Rule 10.4 this splits into a pure `planPause(request)` producing an explicit ordered
plan, and an `executePause(plan)` that performs the side effects. `--dry-run` prints the
plan — which for a fleet-wide operation is the highest-value part of the feature.

**A cascade walks through members that are already in the target condition.** This is what
makes a failed cascade resumable, and it is subtler than plain idempotency. If
`unpause --cascade caddy` gets caddy up but fails on one of the websites that depend on it,
re-running it must be accepted even though caddy is no longer paused, and must continue past
caddy to reach the consumers that still need unpausing. So "unpausing an unpaused module
changes nothing" must NOT mean "the cascade stops here" — the named module being already
unpaused is not an error and not a reason to halt.

An already-unpaused member is **skipped, not redeployed** — a redeploy would be wasted work.
That is safe because of D4: a failed unpause leaves its module *paused*, so an unpaused member
is one that either succeeded or was never paused. There is no "unpaused but never redeployed"
state to worry about.

The same applies in reverse for `pause --cascade` over a partially paused set.

### D6. Interview questions, not prompts

Cascade pause/unpause affects modules the operator did not name, so it needs confirmation.
Per the repo rule, that is an **event-bus interview question**, not a stdin prompt, so the
operation is drivable headlessly (CI, the MCP, a remote responder). A `--yes` flag wins when
given.

### D7. Visibility is part of this change, not a follow-up

- `module list` / `module status` render `PAUSED (3d)` — state plus age.
- `system doctor` reports **any** paused module. Not past a threshold — paused is a degraded
  state, full stop. (This replaces the threshold the first draft proposed, and is simpler:
  no configuration, no tuning, no argument about the right number.)
- The pause is recorded with a reason so the row explains itself.
- **Every celilo MCP command response carries a warning when any module is paused.** This is
  the strongest of the four, because it does not depend on the operator choosing to look. A
  pause is discovered incidentally, while doing something unrelated, which is exactly how a
  forgotten one gets caught. It should name the modules and their ages, and stay cheap enough
  to compute on every call (one indexed query).

This is deliberately not deferred. A pause suppresses alerts by design, which means the
normal signal that something is wrong is switched off; the only remaining defence is that
the paused-ness itself is loud. The fleet had just run 20 hours of failing forgejo backups
whose sole symptom was a column of `0 B` rows that read as healthy cadence — the same
failure shape, and the argument for building the detector at the same time as the mechanism.

### D8. The MCP runbook is the stand-in for `module replace`

The `celilo-mcp` server's instructions gain an explicit provider-swap sequence (pause the
consumers, remove the old provider, import/configure/deploy the new one, unpause). This is
what makes deferring `replace` acceptable: the orchestration exists as instructions an agent
follows, rather than as code, and the risky steps stay individually visible to the operator.

## Risks / Trade-offs

**A forgotten pause is a silent outage with alerting deliberately off** → D7: age shown in
`list`/`status`, `doctor` reports any paused module, reason recorded, and every MCP command
response warns while anything is paused. Highest-severity risk in this design; it is why D7 is
in scope, and why the warning is unconditional rather than threshold-gated.

**Cascade pause fails partway, leaving the fleet half-paused** → the half-paused state is
durable, visible, and safe (paused modules are merely quiesced, not broken). Progress is
recorded in `module_operations`, and re-running the cascade is idempotent.

**Cascade unpause fails partway, so some consumers are still bound to nothing** → unpause is
provider-first, so the provider is live before any consumer redeploys; a failure leaves the
remaining modules paused rather than mis-bound. Resumable via `module_operations`.

**The guard change makes removal stricter for `optional` consumers** → more modules must be
paused than before for some removals. Intended (D3), but it will surface as "this used to
work". The error message must name *why* a module is a dependent (`requires` vs `optional`).

**A paused module drifts** while the world changes around it — its config is preserved but
the fleet it rejoins may differ → unpause's full redeploy re-resolves everything, which is
the mitigation; but a very long pause plus a breaking capability version change will fail at
unpause rather than at pause. Acceptable: it fails loudly, at a moment the operator is
watching.

**`--stop-infra` on a machine-hosted module** could stop something that hosts other modules
→ D2 (revised): it is not applicable there at all. celilo acts only on infrastructure it
provisioned, so the risk is removed by design rather than managed by implementation.

**Pause does not stop the data plane, so a consumer keeps serving with stale resolved
config** → deliberate (D2). Safe for the deploy-time capabilities we have; would need
revisiting if a capability were ever consumed on the request path.

## Migration Plan

Additive schema change (`pausedAt`, `pauseReason` nullable), so no data migration and
nothing to backfill — every existing module is simply not paused. Ships with `@celilo/cli`,
so it reaches the fleet via the apt path; note `apt upgrade` does not auto-apply DB
migrations (ISS-0100), so the migration must be applied on celilo-mgr before use.

Rollback is *better* under the revised D1 than it was under the flag design, which is worth
recording because it inverts this note's first draft. Old code reading `state = 'PAUSED'` hits
a value outside its union and fails to recognise it, rather than reading a module as live
because it ignored a column it did not know about. Loud beats silent. It is still not a good
idea to downgrade while modules are paused — the old CLI has no `unpause` to bring them back —
so the release note stands: unpause everything before rolling the CLI back.

## Open Questions

None outstanding.

### Closed by review

- ~~Is `ERROR` a pausable state?~~ → **yes.** Pausable, so an operator can stop the noise while
  working on it. Folded into D1.

- ~~The doctor threshold for "paused too long"~~ → **no threshold.** Doctor reports any paused
  module, because paused is a degraded state. Simpler than the first draft: nothing to
  configure, nothing to tune, no argument about the right number. Folded into D7.
- ~~Whether `pause` refuses while the module has an in-flight operation~~ → **yes, it refuses.**
  Promoted from an open question to a requirement.