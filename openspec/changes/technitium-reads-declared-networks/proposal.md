## Why

`technitium` reconstructs, by hand, a list celilo already holds.

```ts
const zoneSubnets: ZoneSubnet[] = [];
if (config.dmz_subnet)         zoneSubnets.push({ zone: 'dmz',               subnet: config.dmz_subnet });
if (config.app_subnet)         zoneSubnets.push({ zone: 'app',               subnet: config.app_subnet });
if (config.secure_subnet)      zoneSubnets.push({ zone: 'secure',            subnet: config.secure_subnet });
if (config.vpn_subnet)         zoneSubnets.push({ zone: 'control-plane-vpn', subnet: config.vpn_subnet });
if (config.secure_mgmt_subnet) zoneSubnets.push({ zone: 'secure-mgmt',       subnet: config.secure_mgmt_subnet });
```

Nine manifest variables in `variables.owns`, nine `celilo/types.d.ts` fields and five `if`s,
to rebuild `Array<{zone, subnet}>` — which is precisely what `readDeclaredNetworks` returns,
and has returned since celilo#759 added it for the firewall classifier.

This is not a tidy-up. The list is **fail-closed**, and a missing entry blackholes a client
population in silence.

**What that cost, on 2026-08-14.** `vpn_subnet` never materialised (a `source: system` derive
whose system key was declared after the module was configured — see
`derived-value-recomputation`). So `10.255.255.0/24` was absent from the split-horizon map.
Technitium's app matches a query's source against the explicit CIDRs plus a `public` group,
and `public` means *publicly routable* — deliberately not `private`, because `private` shadowed
the more-specific 10.x zone CIDRs. An RFC 1918 source with no explicit entry therefore matched
NOTHING and received NOERROR with zero records. Names fell through to public DNS, which answers
with the WAN address, which cannot hairpin from inside. The operator could not reach the forge
by name from the admin VPN, with every service healthy and no alert firing.

Two properties of that failure are worth naming, because they are what this change is really
about. Forgetting an entry produces **no answer**, not a worse answer. And the symptom surfaces
two hops from the cause, as "the forge is down".

## What Changes

- The capability SHALL build its split-horizon view map from the assembled declared-network
  set, not from per-zone config variables.
- The nine `network.*`-derived variables SHALL be DELETED from `variables.owns` and from
  `celilo/types.d.ts` (Rule 3.9 — no deprecated alias, no accept-both shim).
- `internal` SHALL keep its distinct treatment: its clients receive the natIp answer, every
  other declared network receives the in-zone answer. This is a property of the topology, not a
  preference — the `internal` range cannot route into the 10-net and must arrive through the
  firewall's DNAT — and it has exactly one member and always will. It is expressed as a named
  rule in the module, not as a role field on the declaration.
- Gateways SHALL come from the same assembly rather than three `*_gateway` variables.
- A query matching NO view SHALL emit an event. A source that matches nothing is an undeclared
  source talking to the fleet; that is worth an alert, not a shrug. The system SHALL keep
  failing closed and SHALL stop failing quietly.

Deliberately NOT changed: no permissive RFC 1918 fallback. A fallback that quietly serves a
working-but-wrong answer to an undeclared source would hide exactly the condition an operator
needs to see, and `private` as a catch-all is the specific mistake that shadowed the zone CIDRs
before.

## Capabilities

### Modified Capabilities
- `internal-dns-zone-views`: view membership is derived from declared networks rather than
  enumerated per zone; an unmatched query becomes observable.

## Impact

- `modules/technitium/scripts/dns-internal-functions.ts` — `zoneSubnets` / `gatewayIps`
  assembly deleted; `buildSplitHorizonAppData` unchanged in shape.
- `modules/technitium/manifest.yml` — nine variables deleted; version bump (module content
  change, NOT a changeset).
- `modules/technitium/celilo/types.d.ts` — regenerate.
- `apps/celilo/src/hooks/capability-loader.ts` — inject the declared-network reader into the
  `dns_internal` factory, as it already does for `firewall`.

## Sequencing

Soft dependency on `networks-are-declared-not-written`. `readDeclaredNetworks` works today, so
this change could land first — but it would then need the LIVE reader shape (a function called
at use time) to survive networks being written mid-run. Once networks are declared rather than
written, nothing is written mid-run and the reader can be eager. Doing this change first means
building machinery that change then makes unnecessary.

Independent of `derived-value-recomputation`. That change repairs the derive-then-persist path;
this one stops depending on it for this data. Either alone would have prevented 2026-08-14.

## Resolved during review

- **The `dns-client-config` aspect does NOT have this problem.** Checked: its resolver
  selection is a single special case, not an enumeration —
  `dns_ingress_ip if target_zone == 'internal' and dns_ingress_ip else dns_server_ip`. A new
  network needs no change to it. It is also structurally exempt: the aspect runs on SYSTEMS, in
  zones where systems live, whereas the view map is keyed on the source networks queries ARRIVE
  from. `control-plane-vpn` has clients and hosts nothing, so it never wants an aspect entry.
  The aspect's list may legitimately stay `NETWORK_ZONES`-shaped; only the view list must be
  open-ended.

- **Migration: the nine `module_configs` rows are REMOVED, not ignored** (operator decision,
  Rule 3.9). Leaving them would mean a fleet carrying config whose only remaining effect is to
  confuse the next reader of `module config get`.
