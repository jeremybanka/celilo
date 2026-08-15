## Status

In progress on PR #783. §1, §3.1, §4.2/4.3 and §5.1 landed and proven on the rig; §2,
§3.2/3.3, §4.1 and §5.3 are each blocked on one of two operator decisions (below).
Full CI green on the branch; the e2e subset is 4/5 with the one failure a gap in a new
fixture of this change's own, since fixed and queued to re-run.

Independent of `derived-value-recomputation`; the two may run in parallel, expecting a
merge conflict in `variables/context.ts` and nothing worse. Makes
`technitium-reads-declared-networks` smaller by removing its need for a live reader.

**One consequence worth carrying forward.** `applyDeclarativeDerivations` re-derives only
`capability` and `infrastructure` sources, so a `source: system` value is written once and
never refreshed. Change `network.control-plane-vpn.subnet` after wireguard has deployed and
the module keeps the old range until something forces a re-derive. That is
`derived-value-recomputation`'s territory and was deliberately left alone rather than
touched from two branches — but it means "change the network, redeploy" does not fully work
until that lands. `wireguard`'s `health_check` reports the divergence in the meantime,
which is why that check was restated rather than deleted.

## Open decisions

- **`celilo-mgmt` writes networks too, so 2.1 as written breaks the bootstrap.** Its
  `on_install` shells `celilo system apply-config network.internal.subnet=…` from the
  `ip route` it parsed on the box. That is celilo learning a fact about the world rather
  than a module choosing a range, but it is mechanically the same call. Options put to
  the operator: (A) blanket ban at `apply-config` + move the discovery into celilo as a
  `celilo system discover-network` verb; (B) ban with a carve-out for the two keys;
  (C) static gate only. Recommended: A.
- **Where the well-known-name → suggested-range table lives — RESOLVED.**
  `apps/celilo/schemas/system_config.json`, in a new `suggested` field, deliberately not
  `default` (`getDefaultConfiguration()` seeds every `default:` at `system init`, and
  network addressing is specifically not seeded). That file also already answers which
  attributes a network HAS — it declares `network.<n>.gateway` for the routed segments
  and omits it for `control-plane-vpn` — so no module has to state which it reads.

## 1. Require, don't define

- [x] 1.1 `requires.networks` in the manifest schema: a list of network NAMES, no subnets
- [x] 1.2 Validation rejects any attempt to carry a value on the requirement —
      `.strict()` with a message that says celilo owns the namespace and points at the
      `$system:` read
- [x] 1.3 An undefined required network raises the ensure interview before generation and
      before any hook — `services/network-ensure.ts`, via the generic bus interview
      (`askText`, ISS-0127) rather than a synthetic `ensures` block, because for networks
      there is no provider module to hang one off: celilo is the authority

## 2. Close the write path

- [x] 2.1 `system apply-config` rejects the whole `network.` namespace, not just `.subnet`
      — a module setting a gateway or vlan for a network it does not own would be
      redefining it by increments. `network.bridge` is exempt (a Proxmox bridge name is
      not addressing, and it is the one network key with a schema default)
- [x] 2.2 Test: the refusal names the alternative, because there is one — declare the
      network and read it. A bare rejection would send a module author hunting for a typo.
      Plus the divergence itself: same key, same value, through `system init` and through
      `apply-config`, gets two different answers
- [x] 2.3 Grep proves no module writes a network definition anywhere —
      `test-integration/module/no-module-writes-networks.test.ts`, deliberately crude, with
      prose excluded because a gate that cannot tell an explanation from an instruction
      trains people to stop explaining. Proved firing by restoring iptables' old write

## 3. Convert the two modules

- [x] 3.1 `wireguard` requires `control-plane-vpn`; `client_subnet` becomes a `source: system`
      derive of its range; the `applySystemConfig` call is DELETED. Needed one fix on the
      way: `$system:` derivation stopped at the first hyphen, so the key could never
      resolve (`variables/declarative-derivation.ts`)
- [x] 3.2 `iptables` requires its zone networks; the `applySystemConfig` call is DELETED —
      `requires.networks: [{from: $self:zones}]`, and `provided_networks` deleted outright
      from the manifest, the generated types, `on_install`, its tests and the e2e harness
- [x] 3.3 Resolve the open question on gateways — RESOLVED, and not the way the question
      assumed. The requirement does not need to reach the gateway at all: the gateway is
      the address a router answers on inside the subnet, and celilo already catalogues
      every machine's interfaces, so it is OBSERVED rather than asked. `vlan` is the one
      that genuinely had to be collected — every container-provisioning template reads it
      as the Proxmox NIC tag, and unlike the gateway it cannot be observed — so it is
      asked, optional, blank meaning untagged
- [x] 3.4 Manifests version-bumped: `wireguard` 0.3.0 → 0.4.0, `iptables` 2.3.2 → 3.0.0
      (major — `provided_networks` is gone from its config surface), `celilo-mgmt`
      0.3.0 → 0.4.0

## 4. Retire the mitigations this removes

- [x] 4.1 The firewall's `declaredNetworks` reader STAYS LIVE, and the comment now says why
      on its own terms rather than citing a race. A snapshot would be correct today — the
      last module write is gone and the ensure runs before any capability is built — but
      correctness today is not the property worth having. A stale read costs an interface
      classified `alien`, which on a firewall with a baseline means disabled: the admin VPN
      shut down, the operator locked out of a remote box. A live read costs one query per
      converge. Free insurance against a catastrophic failure is not worth trading for a
      removed `() =>`. And the write paths are not entirely clean anyway:
      `celilo system discover-network` writes `network.internal.*` from inside
      `celilo-mgmt`'s install hook. No firewall capability exists during that deploy, so it
      cannot bite today — liveness is what stops that sentence needing to stay true.
- [x] 4.2 `firewall-interface-classification` §9 marked superseded, pointing here
- [x] 4.3 §9.2's ordering test DELETED — it asserted the order of two side effects, one of
      which no longer happens. Replaced by the property that survives: the hook refuses
      when the network did not reach it. wireguard's `health_check` declaration check is
      kept but restated — it catches DIVERGENCE now (the network changed after the module
      resolved its config), and its remediation points at `celilo system config set`
      rather than at a hook that can no longer write it

## 5. Prove it

- [x] 5.1 e2e: wireguard deploys on a firewall WITH a baseline and `wg0` is never isolated —
      `wireguard-deploy` 8/8, `runId 1fbb3a24`. The evidence is the baseline line itself:
      `Recorded the interface baseline for 10.226.1.254: eth0, eth1, eth2, eth3, wg0`.
      `wg0` is IN it, with the module writing nothing — the network was defined before the
      deploy began. `module config get wireguard client_subnet` = `10.255.255.0/24` proves
      the derive reached the module, which is the value both bugs found on the way here
      would have left undefined. `wireguard-unsupported-provider` 1/1 (`runId 5c7ded56`):
      a REFUSED deploy leaves the network exactly as celilo set it. Blast radius clean:
      `firewall-interface-classification` 6/6, `technitium-pipeline` 7/7 — the latter
      confirming the `$system:` hyphen fix adds views only where the networks exist
      (`dmz`/`app` present, `control-plane-vpn`/`secure-mgmt` correctly absent on a
      topology that defines neither).
- [x] 5.2 Deploying a module whose required network is undefined ASKS —
      `test-integration/module/required-network-ensure.test.ts`, three cases: the literal
      form, the `from:` form, and the already-defined no-op. Pinned at the integration
      layer ON PURPOSE rather than at e2e: the harness sets every zone's addressing before
      deploying the firewall, so on the rig the ensure finds everything defined and asks
      nothing. That is correct behaviour and useless coverage — a suite in which the
      question never fires cannot tell a working interview from a missing one.
- [x] 5.3 Recurrence gate: see 2.3. Decision A settled its shape — the ban is real, so the
      gate asserts the tree matches it rather than standing in for it.

## Evidence not asked for, and worth keeping

- `apps/celilo/test-integration/module/system-derives-resolve.test.ts` — every `$system:`
  derive in every shipped manifest must resolve. Extracts keys MORE permissively than the
  resolver on purpose: reusing the resolver's own regex would make the test agree with the
  bug, which is how a truncated key goes unnoticed. Proved it fails (3 cases) on the old regex.
- `modules/technitium/scripts/dns-internal-functions.test.ts` — `buildZoneSubnets`, extracted
  and table-driven. The view builder was always well tested and every one of those tests HANDS
  IT the zone list, so the suite proved the rendering of views the fleet could not produce.
  These start from config. Proved it fails (2 cases) with a table row removed.
- `modules/technitium/e2e/control-plane-split-horizon.test.ts` — celilo#786. First run reached
  stage 3 and confirmed `secure_mgmt_subnet = 10.226.120.0/24` on a live resolver deploy, the
  derive that had never once resolved. Failed on a gap in the fixture (the registrar was
  configured but not deployed), fixed, re-run queued.
