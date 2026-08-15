## Status

Not started. Independent of `derived-value-recomputation`; the two may run in parallel,
expecting a merge conflict in `variables/context.ts` and nothing worse. Makes
`technitium-reads-declared-networks` smaller by removing its need for a live reader.

## 1. Require, don't define

- [ ] 1.1 `requires.networks` in the manifest schema: a list of network NAMES, no subnets
- [ ] 1.2 Validation rejects any attempt to carry a value on the requirement
- [ ] 1.3 An undefined required network raises the cross-module ensure interview, as
      `dns_registrar` already does for an unmanaged domain

## 2. Close the write path

- [ ] 2.1 `applySystemConfig` rejects `network.*.subnet` keys outright
- [ ] 2.2 Test: a module hook attempting that write fails, and the message says networks are
      celilo's to define
- [ ] 2.3 Grep proves no module writes a network definition anywhere

## 3. Convert the two modules

- [ ] 3.1 `wireguard` requires `control-plane-vpn`; `client_subnet` becomes a `source: system`
      derive of its range; the `applySystemConfig` call is DELETED
- [ ] 3.2 `iptables` requires its zone networks; the `applySystemConfig` call is DELETED
- [ ] 3.3 Resolve the open question on gateways — `provided_networks` carries subnet AND
      gateway, so the requirement needs to reach both
- [ ] 3.4 Both manifests version-bumped (module content change, not a changeset)

## 4. Retire the mitigations this removes

- [ ] 4.1 The firewall's `declaredNetworks` reader may become eager; if it stays live, the
      comment says why rather than citing a race that no longer exists
- [ ] 4.2 `firewall-interface-classification` §9 marked superseded, pointing here
- [ ] 4.3 §9.2's ordering test deleted or restated — it asserts an ordering that carries no
      meaning once nothing is written at run time

## 5. Prove it

- [ ] 5.1 e2e: wireguard deploys on a firewall WITH a baseline and `wg0` is never isolated
- [ ] 5.2 e2e: deploying a module whose required network is undefined asks, rather than
      proceeding and leaving an unattributable interface behind
- [ ] 5.3 Recurrence gate: a module writing `network.*.subnet` fails a check
