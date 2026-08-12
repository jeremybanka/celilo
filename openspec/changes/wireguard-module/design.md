## Context

The firewall (`briq`, the `iptables` module's target) runs a WireGuard tunnel that
celilo did not install and does not know about. Two interfaces exist: `wg0`, the
admin tunnel inward, and `wg1`, which is no longer used and will be removed as
separate cleanup. The keeper script names `wg0` explicitly with a comment warning
against letting a script guess, which tells us the distinction has already bitten
someone.

`converge()` renders the whole ruleset from the registry and applies it
atomically. That is correct behaviour: the registry is the source of truth, and a
rule nobody registered is a rule nobody owns. The VPN's rules are in exactly that
position, so every converge removes them and `fw-keeper.sh --loop` puts them back
within a second.

What the script maintains, and where each stands today:

| rule | status |
|---|---|
| `FORWARD ESTABLISHED,RELATED ACCEPT` | rendered (`ruleset-renderer.ts:130`) |
| `POSTROUTING -o <egress> MASQUERADE` | rendered — but see the downstream gap in `firewall-converge-safety` §2 |
| `FORWARD -o <egress> ACCEPT` | rendered (145) |
| `FORWARD -s <mgmt> -d <zone> ACCEPT` | rendered via `trustedSubnets` (155), since the control-plane-network change |
| `FORWARD -s <zone> -d <mgmt> ACCEPT` | **not** rendered; replies covered by ESTABLISHED, zone-initiated connections are not |
| `FORWARD -i wg0 -d <zone> ACCEPT` | **not** rendered — nothing in celilo models it |

Only the last two are open, and the last one is the reason the script cannot be
switched off.

The capability contract cannot express it. `FirewallCapability` offers
`exposeService`, `unexposeService`, `listExposedServices` — all DNAT port
forwards. "This subnet reaches the zones" is not a port forward.

`trustedSubnets` *is* the right shape and already renders the needed line, but
`loadFirewallZones` builds it solely from `loadControlPlaneSubnet`. There is no
contribution point. (A task in the control-plane change claimed the derived value
was "a default an operator can override"; the override half was never built.)

**The VPN is unmodelled everywhere, not just in the firewall.** technitium
declares `vpn_subnet` with `derive_from: "$system:network.vpn.subnet"`, which reads
like DNS already knowing about the VPN. It does not: that key is absent from
`system_config.json` and unset on the live fleet. The slot cannot be filled — the
same defect as #402, where `secure-mgmt` was known everywhere except where its
subnet could be recorded. So the VPN currently has no representation in DNS or
firewall; one dead declaration is the only trace that anyone tried.

## Goals / Non-Goals

**Goals:**

- celilo owns the WireGuard tunnel: config, peers, and client subnet live in a
  module, not in hand-edited state on the firewall.
- A module can register a trusted source, so its reach survives a converge because
  the converge *emits* it.
- `network.vpn.subnet` becomes settable, so the VPN has one declaration that both
  firewall trust and DNS split-horizon consume.
- `fw-keeper.sh` is retired against evidence, not assertion: `--dry-run` reports
  nothing missing.
- Adopting the module does not require severing the admin tunnel — it is the
  recovery path if the adoption itself goes wrong.
- End-to-end coverage proves each of the above against a real firewall, including
  the negative cases.

**Non-Goals:**

- Removing `wg1`. It is unused and slated for removal, but as separate cleanup —
  bundling a teardown into the change that establishes ownership would make the
  adoption step harder to reason about if something goes wrong.
- A general VPN product in *this* change — multi-tenancy, a user portal, key
  distribution UI. These are wanted later (see D6), so the design must not preclude
  them; it simply does not build them now. What blocks `fw-keeper` is ownership and
  reach surviving a converge, which is small and verifiable.
- The downstream-MASQUERADE renderer bug and diff-before-apply. Both belong to
  `firewall-converge-safety` and are called out in the proposal as items to carry
  forward rather than archive.
- Interface-based firewall matching. Trust is expressed by subnet; see D2.

## Decisions

### D1: A module owns the VPN, not the renderer

The renderer stays free of VPN concepts. The module registers what it needs
through the capability, exactly as caddy registers :443 and technitium registers
its DNS ingress. This is the difference between celilo knowing about a VPN and
celilo having a hardcoded branch for one.

The module also becomes the single declaration point for the VPN's network. Today
`network.vpn.subnet` is derived-from by technitium and settable by nobody; the
module establishes it, which fills technitium's dead slot as a side effect. One
declaration, consumed by both firewall trust and DNS split-horizon — rather than
each subsystem learning about the VPN separately, which is how they came to
disagree.

### D2: Trust is subnet-based, not interface-based

`fw-keeper` matches `-i wg0 -d <zone>`. The module registers a subnet instead, and
the renderer emits `-s <vpn subnet> -d <tier> ACCEPT` — which it already does for
`trustedSubnets`.

Subnet-based matches how every other zone relationship in celilo is expressed and
needs no new renderer input. The loss is that traffic arriving on a different
interface with a spoofed source would match — acceptable because the tunnel
already authenticates cryptographically, and the previous rule trusted the
interface just as blindly.

### D3: `trustedSubnets` becomes a merge, not a derivation

`loadFirewallZones` currently returns the control-plane subnet and nothing else.
It should merge three sources, in precedence order:

1. the derived control-plane subnet (existing behaviour, unchanged when nothing
   else contributes)
2. subnets registered by modules through the capability
3. an explicit operator override

Absent contributions, the rendered set is byte-identical to today's — the upgrade
must be a no-op for a fleet without a VPN module. That property is worth a test,
because it is what makes this safe to ship ahead of the module itself.

### D4: The capability method is OPTIONAL, and its absence is loud

`registerTrustedSource({ subnet, description })` plus removal and a list
operation, mirroring the `exposeService` trio. Narrow on purpose: it grants reach
to every tier, which is a significant privilege, and a general "add arbitrary
FORWARD rule" API would be an invitation to encode anything.

**Optional, because not every provider can implement it.** `iptables` renders its
own ruleset and can. `greenwave` drives a consumer router through its web UI and
cannot. The contract must model that difference rather than pretend it away.

**But absence must fail loudly, not silently no-op.** A consumer checks for the
method and errors when it is missing, naming the provider and what could not be
granted. The existing `unexposeService` documents itself as possibly a no-op on
greenwave; that precedent should NOT be copied here. A port forward that fails to
be removed leaves a rule too many. Reach that fails to be granted leaves a VPN
that cannot see anything — with no error, which is the failure mode that produced
five separate silent-absence bugs in the control-plane work (#402, #404, #411,
#418, #405). The module must refuse to claim reach it cannot get.

This is a `@celilo/capabilities` change, so every consuming module needs
republishing to pick it up (modules run their bundled copy, celilo#173). That cost is real and argues for landing
the capability change and the module together rather than in separate releases.

### D4a: The reverse direction (`-s <zone> -d <mgmt>`) is NOT rendered

Settled during implementation rather than left to be discovered. The renderer
grants trusted → zone and not zone → trusted, and a test pins that so a later
refactor cannot restore it by accident.

Replies are covered by `ESTABLISHED,RELATED`, so nothing that works today
depends on it. What rendering it would add is a standing inbound path from every
managed zone into celilo's control plane, granted implicitly to zones that never
asked for it — and it would break the byte-identical no-op property (D3), which
is what makes composing `trustedSubnets` safe to ship ahead of any module.

A zone that genuinely needs to initiate to a management service now has two
explicit routes that did not exist before this change: expose that service
through `exposeService`, or register the zone as a trusted source. Both are
attributable; the implicit rule was not.

**Open against the live fleet.** If `fw-keeper.sh --dry-run` still reports this
direction missing at step 8.3, that is evidence something on the fleet *does*
initiate zone → control-plane, and the right response is to name it and register
or expose it — not to widen the renderer.

### D5: Adoption must not sever the tunnel

The module takes over a *running* tunnel that is also the operator's recovery
path. Deploying it must be able to adopt existing state — same interface, same
keys, same peers — rather than regenerating and cutting the session it is being
configured over.

Sequence that keeps the tunnel up throughout:

1. deploy the module with the current config, registering the trusted source
2. converge; confirm the rendered set contains the VPN reach
3. stop `fw-keeper.sh --loop`, run `--dry-run`, confirm nothing missing
4. remove the script

Step 3 is the evidence. Until it prints nothing, the script stays.

### D6: Leave room for the VPN to become a product

Multi-tenancy, a self-service portal, and key distribution are wanted later. They
are not built here, but the shape chosen now should not foreclose them:

- **Peers are data, not config prose.** Model a peer as a record (name, public key,
  allowed IPs, enabled) rather than a rendered config blob, so peers can later be
  added by something other than an operator editing module config.
- **Key handling stays server-side.** Private keys never transit config or logs, so
  a future distribution UI does not have to undo a leak.
- **Client addressing is allocatable.** VPN client addresses come from a declared
  subnet, so per-user assignment later is an allocation policy rather than a
  schema change.

Nothing above adds work now beyond choosing a peer representation deliberately.
The point is to avoid a shape that would have to be thrown away.

## Risks / Trade-offs

- **Adoption can lock the operator out.** The change is applied over the very
  tunnel it reconfigures. Mitigation: adopt-in-place (D5), verify the rendered set
  before removing the keeper, and keep a console/LAN path available during the
  cutover. This is the single highest-risk step.
- **Capability change forces a fleet-wide republish.** Every module bundling
  `@celilo/capabilities` must be republished to see the new method (modules run their bundled copy, celilo#173).
  Landing it with the module keeps that to one cycle.
- **Trusted sources are a privilege.** Any module registering one gets reach to
  every tier. Narrow API (D4) plus visibility in `listTrustedSources` is the
  mitigation; an approval gate may be warranted, matching how aspects require
  consent before running code on other modules' systems.
- **Optionality invites a silent path back.** The moment a method is optional,
  the cheapest implementation is a no-op. D4 forbids it, but the contract's
  documentation and a test must both say so, or the next provider will quietly add
  one.
- **Only part of what fw-keeper does is addressed.** The `-s <zone> -d <mgmt>`
  direction is still unrendered. Replies work via ESTABLISHED, so this surfaces
  only for zone-initiated connections to the control plane. It should be settled
  explicitly during implementation rather than discovered when something breaks.
- **A second keeper could reappear.** Nothing structurally prevents the next piece
  of unowned infrastructure from acquiring its own watchdog script. Diff-before-
  apply from `firewall-converge-safety` is what would catch that class, which is
  why the proposal recommends carrying it forward rather than archiving it.
