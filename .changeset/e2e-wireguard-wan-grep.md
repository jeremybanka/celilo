---
'@celilo/e2e': patch
---

Match the firewall's WAN address in `wireguard-deploy` with `grep -oF` rather
than an escaped regex. The escaped form had been wrong twice — once by
hardcoding the pre-renumber prefix, once by over-escaping the replacement — and
both times it matched nothing, produced an empty endpoint, and surfaced 90
seconds later as a handshake timeout.
