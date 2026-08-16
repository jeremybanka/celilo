---
'@celilo/cli': patch
---

Record `control_plane_vpn` and `private_web` in the capability inventory, and
`wireguard`'s new `provides` in the module inventory.

Both docs ship inside the `@celilo/cli` package, and `control_plane_vpn` is
already published — so the inventory was stale for a shipped capability.
