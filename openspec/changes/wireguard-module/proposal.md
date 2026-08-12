## Why

The admin WireGuard tunnel on the firewall was installed and configured by hand,
outside celilo. Nothing in celilo's model owns it, so the rules it depends on
belong to no module — and a `converge()` that correctly rewrites the ruleset from
the registry wipes them, because they are not in the registry.

The live workaround is a shell script, `/tmp/fw-keeper.sh`, running `--loop` on the
firewall and re-adding the missing rules **every second**. Its own header states
the intended exit:

```
# Remove when firewall-converge-safety ships: the renderer will emit these.
```

That framing is wrong, and following it would put the fix in the wrong place.
`ruleset-renderer.ts` has no concept of a VPN and should not grow one: celilo does
not special-case caddy's ports or technitium's DNS ingress either — those modules
*register* their needs and the renderer emits what the registry holds. The VPN is
the one piece of fleet infrastructure with no module to register on its behalf.

**Nothing in celilo knows the VPN exists.** technitium declares a `vpn_subnet`
deriving from `$system:network.vpn.subnet`, which looks like DNS modelling the
VPN — but that key is absent from the system-config schema and unset on the live
fleet (`System config key not found: network.vpn.subnet`). It is an unfillable
slot: someone reached for the concept and there was nowhere to put it. Same defect
class as #402, where `secure-mgmt` existed everywhere except the one place its
subnet could be recorded.

## What Changes

- A **`wireguard` module** brings the tunnel under celilo: interface, listen port,
  peers, and the client subnet become module config rather than hand-edited state
  on the firewall. Deploying it is how the VPN comes to exist, and re-deploying it
  is how it changes.
- The module exposes its listen port through the existing `firewall` capability
  (`exposeService`), exactly as any other service does.
- **`network.vpn.subnet` becomes a real system-config key.** The module establishes
  it, and technitium's long-dead `vpn_subnet` slot finally fills — so the split-
  horizon DNS view for VPN clients starts working as a side effect of the VPN
  becoming ownable.
- **The `firewall` capability gains an OPTIONAL trusted-source registration.** This
  is the missing primitive: today the capability offers only `exposeService` /
  `unexposeService` / `listExposedServices`, all DNAT port-forwards, and none can
  express "this subnet reaches the zones", which is what admin VPN access is.
  Optional because not every firewall provider can implement it — `iptables` will,
  `greenwave` (a consumer router) will not.
- **A consumer that needs the method and does not find it SHALL fail loudly.** Not
  a silent no-op. A VPN module that registers reach behind a provider which cannot
  grant it must say so, rather than leaving a tunnel with no route and no error.
- **`trustedSubnets` becomes contributable rather than derived-only.** It is
  already `string[]` and already renders `-s <subnet> -d <tier> ACCEPT` — the
  right shape. But `loadFirewallZones` computes it solely from
  `loadControlPlaneSubnet`, with no path for a module or operator to add to it.
- `/tmp/fw-keeper.sh` is retired, and its removal becomes a verifiable step: with
  the VPN subnet registered, `fw-keeper.sh --dry-run` reports nothing missing.

Subnet-based trust (`-s <vpn subnet> -d <tier>`) replaces the script's
interface-based rule (`-i wg0 -d <zone>`) deliberately: it matches how every other
zone relationship is expressed and needs no new renderer concept.

## Capabilities

A note on the word, because it means two things here and this proposal uses both:

- **OpenSpec sense** — a spec area, one folder under `specs/`.
- **celilo sense** — a typed provider→consumer contract (`firewall`, `public_web`,
  `dns_internal`) that modules implement and call.

`wireguard-vpn` below is **OpenSpec only**. The module consumes the `firewall`
capability and provides nothing to other modules, so it introduces no new celilo
capability.

`firewall-capability` is **both**: it is the existing OpenSpec spec folder
(`openspec/specs/firewall-capability/`) *and* the celilo capability every firewall
module implements. The requirement changing here is the celilo contract.

### New Capabilities
- `wireguard-vpn`: celilo owns the admin VPN — tunnel config, peers, client
  subnet, and the firewall reach that makes it useful. Covers what a converge must
  preserve and how the module declares it.

### Modified Capabilities
- `firewall-capability`: gains optional trusted-source registration, so a module
  can declare "my subnet reaches the zones" instead of that being derivable only
  from where `celilo-mgmt` happens to live — and so a provider that cannot offer
  it says so rather than pretending.

## Impact

- **New module**: `modules/wireguard/` (manifest, hooks, Ansible role). Ships via
  the celilo registry.
- **`packages/capabilities/src/firewall.ts`**: the capability contract grows an
  optional trusted-source method — an npm-published change, so every consuming
  module needs republishing (modules run their bundled copy, celilo#173).
- **`apps/celilo/src/hooks/capability-loader.ts`**: `loadFirewallZones` must merge
  registered/operator sources with the derived control-plane subnet instead of
  returning only the latter.
- **`apps/celilo/schemas/system_config.json`**: add `network.vpn.subnet` (and its
  gateway/vlan siblings, matching the other zones), which technitium already
  derives from and which cannot currently be set.
- **`modules/iptables/scripts/ruleset-renderer.ts`**: no new concepts; it already
  renders `trustedSubnets`. Its input just stops being single-sourced.
- **`modules/greenwave`**: must explicitly not implement the new method, and the
  contract must make that a legible state rather than an accident.
- **The live firewall**: the hand-built WireGuard config becomes celilo-managed.
  This is a migration of existing running state, not a greenfield install, and the
  admin tunnel is the recovery path if a converge misbehaves — so adoption must not
  require severing it.

### Relationship to `firewall-converge-safety`

This supersedes that change **as the answer to fw-keeper**: the script exists
because the rules are unowned, and ownership is what removes it. Guarding a
converge against removing unattributable rules does not help when the rules should
have been attributable all along.

Two items in that proposal are **not** covered here and would be lost if it is
archived outright:

1. **The downstream-MASQUERADE bug (§2)** — a firewall with `externalIface: null`
   emits no egress translation, so zones lose internet. A genuine renderer defect,
   independent of the VPN.
2. **Diff-before-apply (§4)** — refusing a converge that removes rules it cannot
   attribute. Defence in depth: this change makes the VPN rules attributable, but
   says nothing about the next unowned thing.

Its §1.3 / §3.3 / §3.4 findings — "no rule permits the control plane to reach a
managed zone", "the control-plane network is unknown" — were written before that
derivation existed and now describe checks rather than fixes.

#### Recommendation to that change's owner

`propose/firewall-converge-safety` is held in a separate worktree, so what
follows is a recommendation, not a unilateral change. Nothing in it has been
edited or archived by this change.

1. **Carry forward its §2 (downstream MASQUERADE).** A firewall with
   `externalIface: null` emits no egress translation, so its zones lose the
   internet. A genuine renderer defect, independent of the VPN, and untouched
   here — `ruleset-renderer.ts` still emits `POSTROUTING` only when
   `externalIface` is set.
2. **Carry forward its §4 (diff before apply).** This change makes the VPN's
   rules attributable; it says nothing about the *next* unowned thing. The audit
   check added here (`trusted_sources` / `unowned_trusted_network`) reports an
   unrecognised trusted network when an operator runs `celilo system audit` —
   which is strictly weaker than refusing a converge that would remove it. The
   two are complementary: this one makes the condition visible, §4 makes it
   blocking.
3. **Re-scope its §1.3 / §3.3 / §3.4 from fixes to checks.** The control-plane
   derivation they describe as missing now exists (`loadControlPlaneSubnet`, and
   `loadTrustedSubnets` on top of it). Written as *assertions* they are useful
   regression guards; written as *fixes* they would re-implement what is there.
4. **Archive the remainder.** Its framing — "the renderer will emit these once
   converge-safety ships" — is the wrong place for the fix, and is superseded by
   module ownership. If `/tmp/fw-keeper.sh` outlives this change on any host, its
   header comment should be corrected: it currently promises an exit condition
   (converge-safety shipping) that will not arrive, and would mislead the next
   person to read it into waiting for the wrong thing.
