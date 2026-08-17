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
  departing module required, carrying the departing consumer's id. The provider
  withdraws its own state.
- **A failed cleanup blocks the removal.** The module stays installed. Orphaned
  state is never created silently.
- **A paused provider is skipped**, visibly. That is the escape hatch: pausing
  the provider is how an operator forces a removal through, which makes "I accept
  orphaned state" an explicit action rather than a silent fallback.
- **`services/web-route-cleanup.ts` and its hardcoded call are deleted.** caddy
  withdraws its own routes through the new hook.
- **Consumers stop cleaning up capability state.** Five modules currently do it in
  their own `on_uninstall`; each loses that code, or the withdrawal happens twice.
- **`port_forwards` gains `registered_by`**, mirroring `trusted_sources`. Without
  it the firewall cannot answer "what did this consumer expose", and under the
  rule above that is now the firewall's job.
- **A sync gate over the four hook-name lists** (celilo#821), so the fifth name is
  the last one added to four unchecked lists.

## Impact

- Removal semantics change for **every module in the fleet**, which is why this is
  its own change rather than a patch.
- Affected code: `apps/celilo` (removal path, hook dispatch, manifest schema +
  contract), `@celilo/capabilities` (`HookName`, `PortForward`), and the modules
  `caddy`, `iptables`, `forgejo`, `authentik`, `npm-cache-node`, `wireguard`.
- One destructive migration on `port_forwards` (Phase 0 — no data anyone keeps).
- Changesets: `@celilo/cli` and `@celilo/capabilities` (minor each); every touched
  module bumps its own `manifest.yml#version` (patch).

## Related

- celilo#847 — this issue.
- celilo#846 — the barrier audit this came out of; another agent owns it.
- celilo#821 — the four hook-name lists that have already drifted.
- celilo#840 — `private_web`, which adopts this hook when it lands.
- `openspec/changes/wireguard-manager/` D7 — the pause hazard reused here as an
  escape hatch.
