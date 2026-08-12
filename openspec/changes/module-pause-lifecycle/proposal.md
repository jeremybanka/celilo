## Why

**celilo cannot swap a capability provider.** `module remove <id>` refuses whenever any
other installed module declares a `requires.capabilities` entry naming something the
target provides, and it never asks whether a replacement provider exists. There is no
other surface that expresses "replace provider A with provider B": `module upgrade`
operates on the same module id.

The only path the CLI leaves is to uninstall every consumer, remove the provider, and
reinstall — which for a real fleet cascades far past the provider's direct consumers and
destroys container state that mostly has no `on_backup` hook to protect it.

This is not hypothetical. An ISP physically swapped the operator's edge router, replacing
a GreenWave C4000XG (driven by the `greenwave` module) with an Axon Networks Q1000K
(driven by `axon`, a deliberate fork with an identical capability surface). `greenwave` is
already unhealthy — it cannot authenticate against the new hardware — so the fleet has **no
functioning edge firewall provider and no public inbound**. The removal that would fix it
is refused:

```
Cannot remove 'greenwave': the following installed modules depend on its
capabilities: caddy, authentik, forgejo
```

Installing `axon` alongside does not help. `buildFirewallChain()` selects the edge layer
with `find(p => p.data.has_external === true)` — first row wins, by insertion order — so
`greenwave` keeps the role and `axon` is filtered into the inner-layer path where a
compiled `defineCapabilityFunction` factory cannot be wired and is skipped. The migration
is wedged in both directions, and `--force` does not reach the guard.

The insight that makes this cheap: **the dependency that blocks the removal is a
deploy-time dependency, not a runtime one.** Every consumer calls the firewall from its
`on_install` hook (`caddy/setup-network.ts`, `authentik/setup-admin.ts`,
`forgejo/setup.ts`; `technitium/on-install.ts` for `dhcp_server`). Nothing calls it while
merely serving traffic. So a consumer only has to stop *participating in the control
plane* — not stop running — for its provider to be safely replaced underneath it.

## What Changes

- **New `module pause <id>` / `module unpause <id>`.** Pause quiesces a module's
  control-plane participation: it stops receiving dispatched events and timer-driven
  hooks, stops running health checks, and suppresses its alerts. Configuration, secrets,
  IPAM/VMID allocations, and zone placement are all preserved untouched.
- **Pause does NOT stop the module's infrastructure by default.** The data plane is left
  running, because stopping it is an outage the provider swap does not require — pausing
  `caddy` to swap the *firewall* would otherwise take every website down. An explicit
  `--stop-infra` flag shuts the LXC down for operators who do want the box off
  (maintenance, cost, debugging).
- **`unpause` redeploys.** A paused module cannot return to service without a redeploy,
  and a redeploy re-resolves its capabilities — which is precisely how consumers rebind to
  the new provider, and how provider-local state (port forwards, DHCP DNS) is recreated
  from the consumers that are its authoritative source.
- **The remove guard learns to skip paused modules.** This is the load-bearing change;
  everything else is ergonomics. It is sound rather than a loosening, because `unpause`
  guarantees a redeploy before the module is live again.
- **`module pause --cascade <id>`** computes and pauses the full set of transitive
  consumers in dependency-safe order, rather than making the operator topologically sort
  the fleet by hand. `unpause --cascade` walks the reverse. Both reuse
  `services/update/dep-graph.ts`, which already provides `buildModuleGraph`,
  `topologicalOrder`, and `transitiveConsumers`.
- **Paused state is loudly visible.** `module list` / `module status` show PAUSED and *how
  long*, and `system doctor` fails on any module paused beyond a threshold. A pause is a
  deliberate outage with alerting suppressed; without this it is indistinguishable from
  normal operation. (The fleet just ran 20 hours of silently-failing forgejo backups whose
  only symptom was a column of `0 B` rows that read as healthy hourly cadence — same class
  of defect, and the reason this is in scope rather than a follow-up.)
- **The celilo MCP server carries a provider-swap runbook**, so an agent can drive the
  pause → remove → install → unpause sequence. This is the deliberate substitute for a
  `module replace` command.

### Explicitly NOT in scope

- **`module replace <old> <new>`.** An orchestrated swap (compat checking, config
  carry-over, computing and redeploying the affected closure) is real value but is
  gold-plating for an operation being performed once. `pause --cascade` plus the MCP
  runbook covers it. Deferring it also defers two hard sub-problems: whether the redeploy
  set is the direct consumers or the transitive closure, and what happens to
  provider-local state that cannot travel between module ids
  (`openspec/changes/hook-owned-state` is the same root problem). Pause sidesteps both —
  the operator's pause set *is* the redeploy set, and unpause recreates the state from
  consumers.
- **Fixing the multi-provider precedence race.** Two `has_external` providers resolving by
  row order is tracked separately (celilo#684). Pause avoids it by ensuring the old
  provider is removed before the new one is installed, so the overlap window never exists.

## Capabilities

### New Capabilities
- `module-pause`: pausing and unpausing a module — what quiescence means, what is
  preserved, cascade ordering, and the visibility requirements that keep a pause from
  becoming a silent outage.

### Modified Capabilities
- `module-lifecycle`: adds a requirement that `module remove`'s dependency guard disregards
  **paused** dependents. The guard's behaviour is currently unspecified — the existing
  `Uninstall cleanup` requirement covers only `on_uninstall` hooks — so this is an added
  requirement rather than an edit. It also resolves an existing inconsistency: the guard
  considers only `requires.capabilities`, while `dep-graph.ts` builds edges from `requires`
  **or** `optional`. `technitium` consumes `dhcp_server` under `optional:` and is therefore
  invisible to the guard today, so a removal can orphan its DHCP-handed-out DNS silently
  while correctly blocking on `caddy`.

  It deliberately does **not** exempt a dependent because another provider of the same
  capability exists. Whether celilo should reason about provider substitutability is a
  separate question (celilo#683); pausing is the mechanism relied on here.

The health-check, alerting, and MCP-runbook behaviours are expressed as requirements of the
new `module-pause` capability rather than as edits to `module-health-checks`, `alerting`, and
`celilo-mcp`, since they are new behaviour introduced by pausing rather than changes to what
those capabilities already promise.

## Impact

- `apps/celilo/src/cli/commands/module-remove.ts` — the dependency guard (`:76-103`), and
  the `requires`-only definition of a dependent.
- `apps/celilo/src/db/schema.ts` — `PAUSED` joins the `ModuleState` union, plus nullable
  `pausedAt` / `pauseReason` columns. Adding the union member is deliberate: it makes the
  type-checker enumerate every site that must now consider paused-ness, where a side flag
  would leave them all silently compiling (design D1).
- New CLI commands + completion entries + a `module_pause` / `module_unpause` MCP tool.
- `apps/celilo/src/services/update/dep-graph.ts` — reused unchanged for cascade ordering.
- `apps/celilo/src/services/alerting/suppression.ts` — gains pause as a suppressor.
- The dispatcher / event-bus subscription path — must not deliver to a paused module.
- `apps/celilo/src/services/module-deploy.ts` — unpause's redeploy entry point.
- **Unblocks** the greenwave → axon production migration, which is currently stuck with no
  public inbound.
