---
'@celilo/cli': minor
---

`private_web` has a provider: the `caddy-internal` module.

The loader's `CAPABILITY_MODULE_MAP` gains a `private_web` entry pointing at
`scripts/private-web-functions.ts`. Unlike its sibling `public_web`, which the
framework implements against celilo's `web_routes` table, this capability is
MODULE-provided and keeps its route table in the provider's own config — a
private route in `web_routes` would be picked up and served by the PUBLIC caddy,
which derives its served hostnames from every row (celilo#846).
