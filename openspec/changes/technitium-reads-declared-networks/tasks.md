## Status

Not started. Best done after `networks-are-declared-not-written`, which removes the need for a
live reader here. See the proposal's Sequencing note.

## 1. Consume the assembled set

- [ ] 1.1 celilo injects the declared-network reader into the `dns_internal` factory, as it
      already does for `firewall`
- [ ] 1.2 `zoneSubnets` is built from that set, not from `config.*_subnet`
- [ ] 1.3 `internal` keeps the natIp answer; every other network gets the in-zone answer, as a
      named rule with the topology reasoning written down
- [ ] 1.4 Gateways come from the same assembly, replacing the three `*_gateway` variables
- [ ] 1.5 An ABSENT reader is loud, never an empty list. An empty list reproduces the
      2026-08-14 outage fleet-wide: no entries, everything falls to a `public` that excludes
      RFC 1918, silence for every internal client

## 2. Delete what it replaces

- [ ] 2.1 Nine variables removed from `variables.owns`
- [ ] 2.2 `celilo/types.d.ts` regenerated
- [ ] 2.3 `manifest.yml` version bumped
- [ ] 2.4 Decide and execute the migration for existing `module_configs` rows

## 3. Make silence observable

- [ ] 3.1 A query matching no view emits an event naming the source and the name
- [ ] 3.2 It reaches the operator as an alert
- [ ] 3.3 No permissive fallback is introduced; the response stays empty

## 4. Prove it

- [ ] 4.1 Unit: a network present in the declared set appears in the view map with no module change
- [ ] 4.2 Unit: `internal` maps to natIp while a sibling network maps to the in-zone address
- [ ] 4.3 Unit: an absent reader fails loudly rather than yielding an empty map
- [ ] 4.4 e2e: a client on a declared non-zone network (the VPN range) resolves a fronted host
      to the in-zone address. This is the 2026-08-14 case and it must fail before 1.2
- [ ] 4.5 Check whether `dns-client-config` enumerates zones the same way; file or fold in
