---
'@celilo/e2e': patch
---

`deployFirewall` derives the firewall's declared zone list from the topology it
actually builds, so `opts.zones` stops doubling as a claim about the box's NICs
and goes back to meaning only "which zones get `provided_networks`". The compose
generator and the declaration now share one source of truth, `firewallZoneLegs()`.
