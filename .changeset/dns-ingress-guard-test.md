---
'@celilo/cli': patch
---

Give the DNS-ingress allocate-and-reserve guard a test, by making it callable.

`dns_ingress_ip` is allocated once and reused on every later `module generate`.
Losing that is not a crash: it re-allocates a different address each run,
silently moving the address internal clients use to reach DNS, while every
command still reports success. `module generate` runs repeatedly over a module's
life, so "on the second run" is the normal case, not an edge one.

It had no test at all, because the logic was a branch inside a 900-line
function — an invariant nothing can call is an invariant nothing can test. It is
now `ensureDnsIngressIp`, behaviour unchanged, with eight tests covering reuse,
reservation, per-module isolation, opt-in by `source: infrastructure`, and the
actionable failure when the internal subnet is unset.

Proven to fail (Rule 7.6): removing the guard reddens exactly the two stability
tests and nothing else.
