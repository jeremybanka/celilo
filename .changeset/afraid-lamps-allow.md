---
---

docs(wireguard-manager): correct D10 and record three ratified amendments.

No package release. `design.md` said `private_web` would be "a second caddy
deployment", which celilo cannot express — `modules.id` is a primary key, one row
per module id. It is a separate module, `caddy-internal`. Also records the
ownership-signal change (keys on `registered_peers` existing, because the
installed base already has a seeded `peers = []`), that adopted peers land in
`registered_peers`, and the one gap left without a surface.
