---
'@celilo/capabilities': minor
---

Add `isInSubnet` — prefix-aware IPv4 containment, usable from module scripts.

celilo's IPAM copy parsed the prefix and then ignored it, comparing three
octets, so it was correct for `/24` and wrong in both directions for anything
else (celilo#809). IPAM now re-exports this one rather than carrying its own.
