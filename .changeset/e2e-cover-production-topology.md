---
'@celilo/e2e': patch
---

Move the e2e suite onto the topology the fleet actually runs. Sixteen tests
opted out of the `default` two-hop shape (greenwave owns the WAN, celilo's
firewall is downstream and delegates exposure upstream) in favour of
`direct-internet`, none of them stating a reason; two production incidents have
already come through that gap. They now run `default`, `deployGreenwave()` gives
them the upstream firewall that shape requires, and
`tests/topology-path-coverage.test.ts` is a static gate that fails when an
enumerated topology-specific behaviour loses the coverage that reaches it.
