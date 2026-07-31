---
'@celilo/capabilities': patch
'@celilo/cli': patch
---

Register public DNS by source-IP detection instead of a stored external IP

`register_route` demanded a stored copy of caddy's external IP and threw
"caddy has no known external IP" when it was missing. It was always missing:
caddy produced a `public_ip` hook output that its manifest never declared, so
the framework discarded it. A fleet whose public DNS was entirely correct could
not register a new hostname (#464).

The registrar already supported the fix. `RegisterHostRequest.ip` is optional and
documented as "if omitted, the underlying provider uses the source IP of the DDNS
request (Namecheap-style auto-detection)". Since the update leaves the fleet
through the same SNAT that inbound traffic returns to, the observed source address
is by construction the address the internet must dial — correct even when the
external address changes, with nothing to store, refresh, or let go stale.

- `PublicWebCredentials.externalIp` is removed, along with the guard that threw.
- caddy and authentik no longer capture `externalIp` or return a `public_ip` that
  nothing declared and nothing consumed. Their `exposeService` calls are unchanged
  — the port forward was always the point.
- authentik additionally gated its own DNS registration on `&& publicIp`, so an
  unknown external IP skipped the record silently. That gate is gone.
