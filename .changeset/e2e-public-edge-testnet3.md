---
'@celilo/e2e': patch
---

Renumber the simulated public edge (`isp-external`) from `100.100.0.0/24` to
`203.0.113.0/24` (TEST-NET-3, RFC 5737). The old prefix was carrier-grade NAT
space (RFC 6598), which forced every classifier in the suite to treat a carrier
address as publicly routable — the suite depended on the wrong answer, so no
green run could ever catch a firewall publishing an address it does not own.
`zone-classifier` now treats RFC 6598 as reserved rather than public.
