---
'@celilo/capabilities': minor
'@celilo/cli': patch
'@celilo/e2e': patch
---

Add the shared address classifier: `isPubliclyRoutable`, `nonRoutableReason`,
`parseIpv4` and one `subnetContains`. RFC 6598 carrier-grade NAT is no longer
treated as publicly routable, so an address the caller cannot be reached at can
no longer be selected as a firewall's external edge. The two other CIDR
containment implementations — the backend's `ipInSubnet`, which mishandled `/0`,
and the e2e harness's `inCidr` — are deleted rather than aliased.
