## Why

A `module deploy caddy` took the whole fleet offline.

The firewall converge renders the **complete** ruleset and applies it atomically via `iptables-restore`. That is the design, and it is a good design — the registry is the source of truth, so drift is impossible. But it has a corollary nobody had to face while the firewall ran permissive: **anything the renderer does not emit ceases to exist.** When the posture changed to a rendered default-DROP, rules that had been implicit for years silently stopped being produced, and the first deploy that converged deleted them.

Observed in production, in one deploy:

- **Egress SNAT vanished.** `renderRuleset` emits `POSTROUTING … -j MASQUERADE` only when `state.externalIface` is set, commented *"Absent when there's no external interface (upstream does it)."* On a downstream firewall — no WAN of its own, default route via an upstream router — that assumption is false. Greenwave NATs `192.168.0.0/24` but has no route back to `10.0.0.0/8`, so zone traffic left with un-SNAT'd `10.0.x` sources and was never answered. Every zone lost internet.
- **The management network was never in the rendered set at all.** `trustedSubnets` came from `network.internal.subnet` (`192.168.0.0/24`) while celilo-mgr lives on `10.0.120.0/24`, so default-DROP cut the control plane off from every zone it manages.
- **A service's DNAT disappeared** because the deploying module re-registered only its own forwards.

The cascade: converge → egress SNAT gone → celilo-mgr cannot resolve the registrar → caddy's `on_install` fails at `registerHost` → it aborts *before* writing the real Caddyfile → caddy is stranded on its `:80` bootstrap config → every fronted service (apt repo, git forge, websites) goes dark. Recovery required hand-writing `iptables` rules over a VPN.

The deeper problem is not any single missing rule. It is that **a converge can remove rules it did not author, silently, with no diff and no confirmation** — so an incomplete renderer degrades from "a rule is missing" to "the fleet is unreachable," and the failure surfaces somewhere unrecognisable (a DDNS timeout) rather than at the firewall.

## What Changes

- **Emit egress SNAT on a downstream firewall.** When there is no `externalIface` but there *is* an `egressIface`, render `POSTROUTING -s <zone subnets> -o <egressIface> -j MASQUERADE`. Zone traffic is currently permitted to leave (`-A FORWARD -o <egress> -j ACCEPT`) without being made answerable; permission and translation must be emitted together or neither.
- **Diff before apply.** The converge SHALL compute what the rendered ruleset would *remove* from the live table, and refuse to apply a removal it cannot attribute to a registry change. **BREAKING** for `converge()`'s current unconditional-apply contract.
- **Never render a ruleset that strands the control plane.** Treat "the control plane can still reach the zones it manages, and the zones can still reach their egress" as a property the rendered set must satisfy, checked before apply rather than discovered afterwards.
- **Report, don't silently degrade.** A converge that drops rules, or renders without egress translation, SHALL say so — at the point of convergence, not three failures downstream.

Management-network *trust* is deliberately out of scope: `recognize-management-network` already derives `trustedSubnets` from where `celilo-mgmt` is deployed. This change assumes that fix and adds the guard that would have caught its absence.

## Capabilities

### New Capabilities
- `firewall-converge-safety`: what a rendered ruleset must guarantee before it is applied — egress translation for every zone permitted to egress, reachability for the control plane, and an attributable diff for every removal.

### Modified Capabilities
- `firewall-converge`: the renderer gains the downstream-egress case; `converge()` gains a pre-apply diff and refusal.

## Impact

- `modules/iptables/scripts/ruleset-renderer.ts` — the downstream SNAT case (pure function, directly unit-testable).
- `modules/iptables/scripts/firewall-functions.ts` — `converge()` grows the diff/refuse step.
- `packages/capabilities/src/remote.ts` — `applyRenderedConfig` retains its pre-apply backup as the previous rendered set instead of deleting it (see design D6).
- **Two delivery paths, and the capabilities one is the trap.** The renderer/converge changes ship as an **iptables module** republish → `module update` → redeploy. But the `applyRenderedConfig` change is in `@celilo/capabilities`: publish to npm, then **republish every consuming module**, because a module runs the capability code it *bundles* (modules run their bundled copy, celilo#173). Shipping only the module leaves the retained-previous-render half absent, and the diff silently has no baseline. No `.deb`.
- Until it lands, every converge re-breaks the hand-restored rules, so no module can be safely deployed on this fleet.
- Related: `recognize-management-network` (control-plane trust), exposeService must create the natIp ingress (celilo#167).
