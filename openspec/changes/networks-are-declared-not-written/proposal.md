## Why

**celilo owns the network namespace. A module may insist a network exists and read its value.
It may never write one.**

That is not how it works today. `wireguard`'s `on_install` calls
`applySystemConfig(['network.control-plane-vpn.subnet=' + config.client_subnet])`, and
`iptables`' `on_install` does the same for each entry of its `provided_networks`. A module
takes its own config and writes it into celilo's global namespace, at deploy time, from inside
a hook.

Two things are wrong with that, and only one of them is the race.

**The authority is backwards.** celilo knows what range the control-plane VPN should occupy —
or is at least the thing responsible for knowing — before wireguard exists, before it is
configured, before it is deployed. The same is true of a firewall's zones: when a firewall
machine is onboarded, celilo already knows which networks are supposed to exist. A module
arriving later does not get to name them. It gets to say "I need this network to exist", and
celilo answers by supplying the value it holds, asking the operator for one, or refusing.

**The race is a consequence of the authority being backwards.** Because the value travels
imperatively at run time, a consumer that captured config before the hook ran cannot see it.
That is exactly why the firewall's interface classifier could not attribute `wg0`, refused the
converge, and on a firewall with a baseline would have ISOLATED the admin VPN — the operator's
way back into a remote box. The module's ordering was already correct; it declared before it
created, precisely as designed. No ordering inside a hook can fix a capture that happened
before the hook started (celilo#759).

Two mechanisms now exist solely to survive that race: the firewall capability takes a LIVE
reader called at converge time rather than a captured value, and
`firewall-interface-classification` §9 is a whole task group codifying "declare before you
create" as a discipline module authors must remember, with a unit test asserting the ORDER of
two side effects.

Neither is needed once nothing is written at run time. A network defined in celilo's own config
is there before the module deploys — because the deploy is gated on it being there. There is no
window to order around and no staleness to read around.

## What Changes

- A module SHALL declare the networks it depends on as a REQUIREMENT, not a definition:

  ```yaml
  requires:
    networks:
      - name: control-plane-vpn
  ```

  The declaration names the network. It does not carry a subnet, because the module is not the
  authority on the value.

- Deploying a module whose required network is undefined SHALL raise the existing cross-module
  ensure interview, so the operator supplies the range (or accepts a default) BEFORE the deploy
  proceeds. This is the same mechanism `dns_registrar` already uses for an unmanaged domain
  (`MissingProviderInputError` → interview).
- A module SHALL read the value the ordinary way, as a `source: system` derive from
  `network.<name>.subnet`. `wireguard`'s `client_subnet` becomes a READ of the network's range
  rather than the source of it.
- `applySystemConfig` writes of `network.*.subnet` SHALL be DELETED from `wireguard` and
  `iptables` (Rule 3.9 — no deprecated path, no write-if-absent fallback).
- `readDeclaredNetworks` is UNCHANGED. System config remains the single source of networks;
  there is no second source to assemble from, so there is no conflict rule to write and no
  precedence question to answer.
- The firewall capability's `declaredNetworks` reader MAY become eager, since nothing is
  written mid-run once this lands.
- `firewall-interface-classification` §9 SHALL be recorded as superseded: it mitigates a hazard
  this change removes.

## Why this is smaller than the first draft

An earlier version of this proposal had modules DECLARE networks via `provides.networks`, with
`readDeclaredNetworks` assembling from module manifests plus operator config. The operator
rejected it, correctly: that still makes the module an authority on the namespace, just
declaratively instead of imperatively. It also created two problems that vanish under
require-don't-define — what happens when two modules claim one name, and whether an operator's
value or a module's wins.

Neither question exists now. One authority, one source, no assembly.

## On removal

When a module that required a network is removed, the network stays defined. That is correct:
the range describes the world, not the module. `firewall-interface-classification` §9.3 already
reached this conclusion from the other direction, when it dropped "on_uninstall withdraws the
declaration" on the grounds that the network still exists after the module is gone.

## Capabilities

### New Capabilities
- `network-declaration`: celilo owns the network namespace; how a module requires a network,
  and what happens when a required network is undefined.

## Impact

- `apps/celilo/src/manifest/schema.ts` — `requires.networks` shape and validation.
- The cross-module ensure interview — a new trigger for an undefined required network.
- `modules/wireguard/scripts/on_install.ts` — DELETE the `applySystemConfig` call and the
  ordering comment protecting it; `client_subnet` becomes a `source: system` derive.
- `modules/iptables/scripts/on_install.ts` — same for `provided_networks`.
- Both manifests: `requires.networks`, plus a version bump each (module content change, NOT a
  changeset).
- `openspec/changes/firewall-interface-classification/tasks.md` — mark §9 superseded.

## Open questions

- **What supplies the value when the operator has no opinion?** A default in the requiring
  module's manifest is the obvious answer and re-admits the module as an authority by the back
  door. A celilo-side default per well-known network name is more honest and needs a home.
- **`iptables` is a harder case than `wireguard`.** Its `provided_networks` carries subnet AND
  gateway per zone, and the zones are discovered from the firewall's own legs. Requiring them
  by name means celilo must already hold every zone range at onboarding time — which the
  operator states is true, but the onboarding flow needs to actually ask.
