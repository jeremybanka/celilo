---
"@celilo/cli": minor
---

A firewall is now told every network behind it, and `vpn` becomes a defined network zone.

Three related changes, all in service of a downstream firewall being able to translate for everything it fronts:

- The capability-loader passes `lanSubnet` (from `network.internal.subnet`) and `frontedSubnets` (every `network.<zone>.subnet` except the LAN) to the firewall capability. A downstream firewall's egress interface is its LAN leg, so the rule that translates a network toward the internet is the same rule that translates it toward a host on the LAN. Every network behind the firewall needs one; the LAN itself must be excluded, or LAN-to-LAN traffic crossing the firewall would be rewritten for nothing. Declaring `network.<zone>.subnet` is now sufficient to have a zone translated — no module registration required.

- `NETWORK_ZONES` gains `vpn`, the remote-access client subnet, kept distinct from `external` (a cloud/VPS provider's network). `network.vpn.subnet` was already a valid config key and already consumed by technitium; the enum simply did not know the zone existed. Defining a zone activates nothing — per progressive-zone-disclosure, a zone becomes real only when something declares its subnet.

- `AllocatableZone` now excludes `vpn` as well as `external`: a VPN client's address is assigned by the module terminating the tunnel, so IPAM allocating into that subnet would collide. `IpamZone` is aliased to `AllocatableZone` rather than being a hand-written duplicate, and the `zone !== 'external'` guard in the variables context — written when `external` was the only externally-addressed zone — is now `isAllocatableZone(zone)`.
