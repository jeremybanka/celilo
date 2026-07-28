---
'@celilo/capabilities': patch
---

register_route: treat every hostname the provider already serves as
already-registered, not just the first one.

The public A-record guard compared against `defaultHostname` (`hostnames[0]`),
so the 2nd..Nth configured hostname was mistaken for a brand-new one. A route on
`celilo.computer` failed with "caddy has no known external IP" purely because
another domain sorted first -- though the hostname was already served, already
public, and already holding a valid certificate. A hostname outside the
configured set still fails loudly.
