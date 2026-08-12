---
'@celilo/e2e': patch
---

Point the two tests that need the fleet's WAN address at the box that actually
holds it. Under the `default` topology greenwave (`fw-isp`) owns the WAN and
celilo's firewall is downstream with only RFC1918 legs, so looking for a public
address on `fw-main` finds nothing — which made the wireguard endpoint empty and
the website suite's WAN-move a silent no-op.
