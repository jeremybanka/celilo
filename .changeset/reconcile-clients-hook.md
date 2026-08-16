---
'@celilo/capabilities': minor
'@celilo/cli': minor
---

Add the `reconcile_clients` lifecycle hook name.

A module can now declare a hook that reconciles the clients a self-service app
has enrolled against what a VPN provider actually carries. A hook rather than a
bus `handler` subscription because it needs capability injection — a handler
gets none, and this must call `control_plane_vpn`.

Name only: no module declares it yet, and the executor already dispatches any
declared hook generically.
