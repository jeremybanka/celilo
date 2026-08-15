## Status

In progress. §1 and §3.1 landed; §2 and §3.2/3.3 are waiting on two operator decisions
(recorded under "Open decisions" below). Independent of `derived-value-recomputation`;
the two may run in parallel, expecting a merge conflict in `variables/context.ts` and
nothing worse. Makes `technitium-reads-declared-networks` smaller by removing its need
for a live reader.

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

- [ ] 2.1 `applySystemConfig` rejects `network.*.subnet` keys outright
- [ ] 2.2 Test: a module hook attempting that write fails, and the message says networks are
      celilo's to define
- [ ] 2.3 Grep proves no module writes a network definition anywhere

## 3. Convert the two modules

- [x] 3.1 `wireguard` requires `control-plane-vpn`; `client_subnet` becomes a `source: system`
      derive of its range; the `applySystemConfig` call is DELETED. Needed one fix on the
      way: `$system:` derivation stopped at the first hyphen, so the key could never
      resolve (`variables/declarative-derivation.ts`)
- [ ] 3.2 `iptables` requires its zone networks; the `applySystemConfig` call is DELETED
- [ ] 3.3 Resolve the open question on gateways — `provided_networks` carries subnet AND
      gateway, so the requirement needs to reach both
- [ ] 3.4 Both manifests version-bumped (module content change, not a changeset)

## 4. Retire the mitigations this removes

- [ ] 4.1 The firewall's `declaredNetworks` reader may become eager; if it stays live, the
      comment says why rather than citing a race that no longer exists
- [ ] 4.2 `firewall-interface-classification` §9 marked superseded, pointing here
- [x] 4.3 §9.2's ordering test DELETED — it asserted the order of two side effects, one of
      which no longer happens. Replaced by the property that survives: the hook refuses
      when the network did not reach it. wireguard's `health_check` declaration check is
      kept but restated — it catches DIVERGENCE now (the network changed after the module
      resolved its config), and its remediation points at `celilo system config set`
      rather than at a hook that can no longer write it

## 5. Prove it

- [ ] 5.1 e2e: wireguard deploys on a firewall WITH a baseline and `wg0` is never isolated
- [ ] 5.2 e2e: deploying a module whose required network is undefined asks, rather than
      proceeding and leaving an unattributable interface behind
- [ ] 5.3 Recurrence gate: a module writing `network.*.subnet` fails a check
