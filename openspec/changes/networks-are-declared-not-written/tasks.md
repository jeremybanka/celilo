## Status

Not started. Blocks nothing; makes `technitium-reads-declared-networks` materially smaller.
Independent of `derived-value-recomputation` — the two may run in parallel, expecting a merge
conflict in `variables/context.ts` and nothing worse.

## 1. Manifest surface

- [ ] 1.1 `provides.networks` in the manifest schema: name plus a subnet variable reference
- [ ] 1.2 Validation rejects a name that is not kebab-case, and rejects `external`
- [ ] 1.3 Validation rejects two claimants on one name, naming both

## 2. Assembly

- [ ] 2.1 `readDeclaredNetworks` unions system-config rows with `provides.networks`
- [ ] 2.2 A module's declaration resolves from its CONFIG, so it is live before deploy
- [ ] 2.3 `external` stays excluded whichever source it came from
- [ ] 2.4 Test: a declared network appears in the set with the module configured and never deployed

## 3. Delete the imperative writes

- [ ] 3.1 `wireguard` declares `control-plane-vpn`; the `applySystemConfig` call is DELETED
- [ ] 3.2 `iptables` declares its `provided_networks`; the `applySystemConfig` call is DELETED
- [ ] 3.3 Both manifests bumped (module content change, not a changeset)
- [ ] 3.4 Grep proves no `applySystemConfig` writing `network.*.subnet` remains anywhere

## 4. Retire the mitigations this removes

- [ ] 4.1 The firewall's `declaredNetworks` reader may become eager; if it stays live, the
      comment says why rather than citing a race that no longer exists
- [ ] 4.2 `firewall-interface-classification` §9 marked superseded, with a pointer here
- [ ] 4.3 §9.2's ordering test is deleted or restated — it asserts an ordering that no longer
      carries meaning once nothing is written at run time

## 5. Prove it

- [ ] 5.1 e2e: wireguard deploys on a firewall WITH a baseline and `wg0` is never isolated —
      the scenario that could not be staged before, because it required declaring the network
      ahead of the module that declares it
- [ ] 5.2 Recurrence gate: a module writing `network.*.subnet` from a hook fails a check
