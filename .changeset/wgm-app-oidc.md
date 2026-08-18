---
"@celilo/e2e": minor
---

`socksProxy()` / `browser()` accept a `nameserver`, overriding the vantage's baked
resolver.

The proxy is what resolves names for a SOCKS5 client — chromium hands it a
hostname and never resolves it itself — so a test driving a browser at a name
only the fleet's own resolver knows, which is every name on a private ingress,
had no way to make that name mean anything. The rig's baked stub answers a fixed
split-horizon table; a real device on the internal zone is handed the fleet's
resolver. Passing the deployed resolver's DNS-ingress address models that, so
the browser's DNS is the fleet's DNS rather than a pin.

The proxy container's identity now includes the resolver, so two calls differing
only in `nameserver` no longer silently share one container.
