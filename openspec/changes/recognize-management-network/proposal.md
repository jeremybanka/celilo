## Why

The firewall's control-plane trust rule **guesses** where celilo's management server lives instead of asking.

`loadFirewallZones()` (`apps/celilo/src/hooks/capability-loader.ts:682`) sets `trustedSubnets` to `network.internal.subnet`, on the assumption that celilo-mgr is on the internal LAN. That list is what lets the control plane reach every segmented tier through a default-DROP FORWARD chain — the renderer's own comment says celilo "SSHes from management to every deployed box to run hooks/converges/Ansible."

When the management server is *not* on the internal network, the guess is wrong and celilo's own control plane is trusted by nothing. The same gap leaves its network absent from the internal resolver's split-horizon views, because technitium builds those from a fixed list of zone subnets.

Observed in production: celilo-mgr on `10.0.120.0/24` while `network.internal.subnet` is `192.168.0.0/24`. It resolves `apt.celilo.computer` through public DNS to the WAN address, tries to hairpin off its own public IP, and times out — so **celilo cannot upgrade itself** from the apt repo it hosts. Every internal name is affected; apt is merely the loudest.

There is no zone for a management network to occupy, either. `NetworkZone` offers `internal | dmz | app | secure | external`, none of which describes "where the control plane runs."

## What Changes

- Add **`secure-mgmt`** to the `NetworkZone` taxonomy — a real placement zone, since things run there: celilo-mgr today, and management-plane modules (backups, monitoring, a registry mirror) plausibly next. **BREAKING** for exhaustive matches over `NetworkZone`.
- Derive `trustedSubnets` from **the network the `celilo-mgmt` module is actually deployed on**, instead of hardcoding `network.internal.subnet`. This supports a management server on the internal network *or* on `secure-mgmt`, without hardcoding either. **BREAKING** for `loadFirewallZones()`'s current contract.
- Include the management network in the internal resolver's split-horizon views, so control-plane queries resolve to an in-zone address instead of falling through to the public record.
- Capture the management network during **firewall onboarding**, derived from the management server's own address rather than asked cold.
- Report an unrecognized control-plane network instead of degrading silently. Today the resolver returns a well-formed empty answer, DNS falls back to public, and the first visible symptom is an unrelated-looking apt timeout.

The data-plane tier chain (`dmz→app→secure`) is unchanged; `secure-mgmt` is a placement zone, not a step in that pipeline.

## Capabilities

### New Capabilities
- `control-plane-network`: how celilo determines which network its management server occupies, and how that network earns firewall trust and a DNS view.

### Modified Capabilities
- `network-zones`: the `NetworkZone` taxonomy gains `secure-mgmt`.
- `zone-lifecycle`: firewall onboarding records the management network alongside the segmented zone subnets.
- `internal-dns-zone-views`: the view set includes the management network.
- `firewall-capability`: trusted sources derive from the deployed control plane rather than a hardcoded zone.

## Impact

- `apps/celilo/src/db/schema.ts`, `apps/celilo/src/capabilities/well-known.ts` — the `NetworkZone` union (declared in both).
- `apps/celilo/src/hooks/capability-loader.ts` — `loadFirewallZones()` and the `FirewallZones` shape.
- `modules/technitium/scripts/dns-internal-functions.ts` — the `zoneSubnets` construction (an added entry; the renderer already handles arbitrary zones).
- `modules/iptables/**` — onboarding capture of zone subnets; rendered ruleset unchanged in shape.
- `apps/celilo/src/services/zone-detector.ts` — `detectZoneFromIp` returns nothing for a management address today.
- Zone validation, placement selection, and progressive disclosure all enumerate zones and will see the new member.
- Deployments with celilo-mgr on the internal network derive the same subnet as today and render an identical ruleset — the upgrade is a no-op for them.
