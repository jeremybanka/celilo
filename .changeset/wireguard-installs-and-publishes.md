---
'@celilo/e2e': patch
---

e2e: stop baking `wireguard-tools` into the firewall image

The wireguard module is responsible for putting its own software on the host.
Pre-installing it meant the rig proved the tunnel worked on the one kind of host
that could never exercise that step, and the module's real behaviour — refuse
and tell the operator to install it by hand — was invisible for as long as the
suite had existed.

`wireguard-go` stays. A container cannot load a kernel module, so wg-quick needs
a userspace implementation to fall back to; that is the simulator standing in for
hardware it does not have, not a step celilo should be performing.
