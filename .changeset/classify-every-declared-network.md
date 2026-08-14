---
'@celilo/cli': patch
---

fix: classify interfaces against every declared network, not just the six zones

The classifier was fed `network.<zone>.subnet` for each entry of `NETWORK_ZONES`.
celilo also declares networks that are not placement zones — `wireguard`'s
`on_install` writes `network.control-plane-vpn.subnet` — so that declaration was
invisible and `wg0` could not be attributed. The converge refused on it, and on a
firewall that already had a baseline it would have gone further and ISOLATED the
interface: celilo shutting down the admin VPN, which for a remote operator is the
way back in.

Two separate faults had to be fixed for the design's stated behaviour ("the
firewall classifies `wg0` by the same subnet containment it uses for every other
leg") to actually happen:

- The source is now the config itself — every `network.*.subnet` row — so a
  hardcoded list cannot fall behind the networks celilo declares.
- It is read LIVE at converge time rather than snapshotted when the capability is
  built. `wireguard` declares the subnet and brings `wg0` up inside ONE hook run,
  deliberately and in that order, and a snapshot taken before any hook ran cannot
  contain a declaration written during it. Injected the same way, and for the same
  reason, as the trusted-source store.

`celilo firewall interface list` had its own copy of the zones-only walk, and
would have reported `wg0` as ALIEN — "this will be isolated" — about an interface
the converge leaves alone. It now uses the same reader, so the report and the
converge cannot disagree.

Also fixes `wireguard`'s `network_declared` health check, which compared the whole
`key = value` line printed by `celilo system config get` against a bare subnet and
so could only ever fail. It had never passed against the real CLI; every unit test
injected a stub returning the bare value.
