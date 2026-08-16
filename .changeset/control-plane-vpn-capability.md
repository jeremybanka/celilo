---
'@celilo/capabilities': minor
---

Add the `control_plane_vpn` capability contract — how a module registers and
revokes clients on the control-plane VPN, and reads the endpoint, server public
key and client address pool a client configuration needs.

Contract only. The `wireguard` provider follows separately: a module resolves
`@celilo/capabilities` from its own bundled copy (celilo#173), so a provider
cannot typecheck against a capability that is not on the registry yet.
