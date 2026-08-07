---
'@celilo/e2e': minor
---

An off-fleet vantage point in the e2e rig: a second public resolver and an IP
echo service.

The topology could not express the question celilo's `public_dns` check asks.
`system init` points celilo at comcast-resolver, and celilo refuses to accept a
resolver it already uses as evidence about the public internet — correctly,
since a check that used the fleet's own resolver would pass whatever the
internet sees. So there was no off-fleet resolver to check *from*, and nothing
to supply the expectation.

- `public-resolver` (`SIMULATOR_IPS.PUBLIC_RESOLVER`) — the rig's 1.1.1.1, a
  peer of comcast-resolver rather than a replacement. Same image, different
  startup: it sits on `internet-external` with the authoritative servers.
- `ip-echo` (`SIMULATOR_IPS.IP_ECHO`) — the rig's api.ipify.org. Reports the
  source address a request appears to come from, which for the customer fleet
  is the firewall's external address after SNAT.

Both are ordinary `internet-external` simulators and are covered by the
existing `public-sim-routes` recurrence gate — which caught them shipping
without the ISP-edge return route, the failure that made the new e2e stage pass
for the wrong reason before it was fixed.
