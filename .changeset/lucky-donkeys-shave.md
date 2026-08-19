---
'@celilo/wellspring': minor
---

Report the wg-quick DNS re-application storm as its own overlay finding.

A `wg-quick` tunnel whose config carries a `DNS =` line re-applies that resolver
to EVERY network service every ~2 seconds for as long as it is up, which on the
machine this was found on meant ~114 `networksetup` processes per 10 seconds
sustained for 5h31m, holding `airportd` at 66.7% CPU and load average at 122.

Wellspring already knew about the behaviour but only as a footnote on the
"VPN is UP" status finding, so it was never said unless the operator was already
looking at a resolver problem — and wellspring had started the tunnel itself.
It is now a `warn` finding in its own right, naming the tunnel, the per-minute
cost, why `airportd` is implicated, and the `/etc/resolver` fix.

Detected from state already read: `set_dns` writes the same resolver to every
service, which nothing else does, so it costs no extra probe. Observational
only — it does not bring the tunnel down.
