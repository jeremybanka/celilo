## Why

**When a module is removed, the providers whose capabilities it used are never
told.** Each provider keeps whatever it minted for that consumer, forever, and
nothing looks broken. Remove a module whose OIDC client authentik minted and the
client lives on; remove one holding a firewall port-forward and the DNAT rule
stays in the ruleset with nothing left that claims it.

There is exactly one exception, and it is hardcoded in the generic removal path
(`cli/commands/module-remove.ts:254`):

```ts
import { cleanupWebRoutesForModule } from '../../services/web-route-cleanup';
const routeCleanup = await cleanupWebRoutesForModule({ moduleId, db });
```

celilo core calling one capability's cleanup by name. It works, it is the only
capability that gets cleaned, and it is a barrier violation (celilo#846).

**The other half of the primitive already exists.** `services/remove-guard.ts:78`
derives consumers from manifests:

```ts
const required = (candidate.manifest.requires?.capabilities ?? []).map((c) => c.name);
```

celilo can already answer "who consumes capability X". It uses that answer only
to *refuse* removals, never to *notify* providers.

Full write-up: celilo#847.

## What Changes

- **A new lifecycle hook, `on_consumer_removed`.** A provider declares it; celilo
  dispatches it during `module remove`, once per provider of a capability the
  departing module consumed, carrying the departing consumer's id. The provider
  withdraws its own state.
- **Every framework-injected store stamps the consumer's id.** The call already
  carries it — `CapabilityFactoryContext.consumerModuleId` shipped in
  `@celilo/capabilities` 1.5.0 — but `port_forwards` records no owner, so the
  firewall cannot answer "what do I hold for this module".
- **A failed withdrawal never blocks the removal.** The removal proceeds and the
  *provider* is marked ERROR — the hook is a full converge, so a failure means its
  state is unknown, not merely stale.
- **Withdrawal leaves the consumer-facing capability surface.**
  `firewall.unexposeService`, `firewall.withdrawTrustedSource` and
  `public_web.unregister_routes` are removed; nothing calls them once the five
  self-cleaning consumers are migrated.
- **`services/web-route-cleanup.ts` and its hardcoded call are deleted.** caddy
  withdraws its own routes through the new hook.
- **`port_forwards` gains `registered_by`, inside the unique index** — ownership
  is a set, not a label, or removing one consumer deletes a rule another still
  needs.
- **A consumer's write declares its complete set** (celilo#855), so a redeploy
  that drops a port drops the rule. Today nothing removes a forward a consumer
  stopped wanting, and removing `unexposeService` from the surface closes the only
  other way to fix it.
- **One `HOOK_NAMES` list** (celilo#821, landing first as its own PR): the other
  three are deleted and the type-checker becomes the gate.

## Impact

- Removal semantics change for **every module in the fleet**, which is why this is
  its own change rather than a patch.
- Affected code: `apps/celilo` (removal path, hook dispatch, manifest schema +
  contract), `@celilo/capabilities` (`HookName`, `PortForward`, and three removed
  methods), and the modules `caddy`, `iptables`, `greenwave`, `axon`, `authentik`,
  `forgejo`, `generic-cpanel-hosting-provider`, `npm-cache-node`, `wireguard`.
- One destructive migration on `port_forwards` (Phase 0 — no data anyone keeps).
- Changesets: `@celilo/cli` and `@celilo/capabilities` — **major**, since methods
  are removed from a published interface. Every touched module bumps its own
  `manifest.yml#version` (patch).
- Closes celilo#821 and celilo#855; overlaps celilo#631 (forgejo runner
  deregistration).

## Related

- celilo#847 — this issue.
- celilo#846 — the barrier audit this came out of; another agent owns it.
- celilo#821 — the four hook-name lists that have already drifted.
- celilo#857 — `caddy-internal` / `private_web`, the first module that will adopt
  this hook, and already keeping its route table in its own module config.
  (Supersedes the celilo#840 reference in celilo#847's body; #840 was closed as
  wrong by design.)
- `openspec/changes/wireguard-manager/` D7 — the pause hazard reused here as an
  escape hatch.
