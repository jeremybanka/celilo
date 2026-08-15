## Why

A module that creates a network writes the fact imperatively, from inside a hook, at deploy
time. `wireguard`'s `on_install` calls `applySystemConfig(['network.control-plane-vpn.subnet=' +
config.client_subnet])`; `iptables`' `on_install` does the same for each entry of its
`provided_networks`. Both are publishing something they already knew: `client_subnet` and
`provided_networks` are ordinary module config, set before any hook runs.

Writing a known fact at run time, into global state, creates a race that then has to be
designed around — and the designing-around has already cost real outages.

**The race.** celilo builds a hook's capability objects, capturing config, and only then runs
the hook. A row written during the hook cannot be in a snapshot taken before it. So the
firewall's interface classifier could not see `network.control-plane-vpn.subnet` at the moment
it classified `wg0`, refused the converge, and on a firewall with a baseline would have
ISOLATED the admin VPN — the operator's way back into a remote box. The module's ordering was
already correct: it declared the network before creating the interface, exactly as designed.
No ordering inside the hook could have helped, because the capture happened before the hook
started (celilo#759).

**The designing-around.** Two mechanisms now exist solely to survive that race. The firewall
capability takes a LIVE reader called at converge time rather than a captured value. And
`firewall-interface-classification` §9 is an entire task group codifying "declare before you
create" as a discipline module authors must remember, with a unit test asserting the ORDER of
two side effects.

Neither is needed if the fact never travels imperatively. A network declared in a manifest
exists from the moment the module is configured: before the hook, before the interface, before
anything can observe an inconsistent state. There is no window to order around and no
staleness to read around.

## What Changes

- A module SHALL declare the networks it brings into existence in its manifest, as
  `provides.networks`, each with a name and a subnet expressed as a normal variable reference:

  ```yaml
  provides:
    networks:
      - name: control-plane-vpn
        subnet: $self:client_subnet
  ```

- `readDeclaredNetworks` SHALL assemble the declared-network set from BOTH sources: operator-set
  `network.<name>.subnet` system config rows, and `provides.networks` across configured modules.
  A module's declaration is live as soon as its config supplies the value — no deploy required.
- `wireguard` and `iptables` SHALL declare their networks and SHALL NOT write them through
  `applySystemConfig`. The imperative writes are deleted, not deprecated (Rule 3.9).
- The firewall capability's `declaredNetworks` reader MAY become eager once nothing is written
  mid-run. The live shape is kept only while an imperative writer still exists.
- `firewall-interface-classification` §9's declare-before-create discipline SHALL be recorded as
  superseded: it describes a hazard this change removes rather than mitigates.

## Capabilities

### New Capabilities
- `network-declaration`: how a network comes to be known to celilo — who may declare one, where
  the declaration lives, and when it takes effect.

### Modified Capabilities
<!-- firewall interface classification consumes declared networks; its behaviour is unchanged,
     only the timing guarantee it can rely on improves -->

## Impact

- `apps/celilo/src/manifest/schema.ts` — `provides.networks` shape and validation.
- `apps/celilo/src/hooks/capability-loader.ts` — `readDeclaredNetworks` assembles from both
  sources; the reader may stop needing to be live.
- `modules/wireguard/scripts/on_install.ts` — delete the `applySystemConfig` call and the
  ordering comment that exists to protect it.
- `modules/iptables/scripts/on_install.ts` — same, for `provided_networks`.
- `modules/*/manifest.yml` — `provides.networks` for both, plus a version bump each (module
  content change: a manifest version bump, NOT a changeset).
- `openspec/changes/firewall-interface-classification/tasks.md` — mark §9 superseded.

## Open questions

- **Conflicts.** Two modules declaring the same network name, or a module declaring a name an
  operator already set in system config. Last-writer-wins is not acceptable for something the
  firewall attributes interfaces against. Proposed: a conflict is an error at validation time,
  naming both claimants.
- **Removal.** When a module is removed, its declaration goes with it. An interface still
  holding an address in that range then becomes unattributable — which is correct (the network
  genuinely is no longer declared) but must not be silent. It is exactly the case
  `firewall-interface-classification` D12 protects: the interface is in the baseline, so it is
  reported and not disabled.
- **Ordering within assembly.** Does an operator's explicit `network.<name>.subnet` override a
  module's declaration of the same name, or conflict with it? Proposed: conflict, per above.
- **`external`.** Excluded from the assembled set today because it is the routability residual,
  never subnet-matched. That exclusion must survive assembly from a second source.
