---
'@celilo/cli': patch
---

Record axon's DHCP behaviour in the module inventory: the Q1000K's pool-value
regeneration and the two mechanisms that hold against it, plus the new optional
`dhcp_pool_start`/`dhcp_pool_end` bounds and why they matter — celilo's IPAM
allocates on the same subnet the router leases from and has no knowledge the
DHCP pool exists, so nothing otherwise stops the router handing out an address
celilo already assigned.

Docs only; `CELILO_CORE_MODULES.md` ships inside the `@celilo/cli` tarball.
