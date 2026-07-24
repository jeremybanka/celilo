## Why

Internal split-horizon DNS currently resolves user-facing **service names** (e.g.
`www.<domain>`, `auth.<domain>`) to the provider container's own zone-side IP (e.g.
caddy's address inside `dmz`). Human users live in the `internal` placement zone and
cannot route directly to `dmz`/`app`/`secure` zone-side IPs — they must traverse the
firewall's LAN-side DNAT ingress (`natIp`). As a result those service-name records are
currently unreachable from the internal network: they point at the wrong IP tier.

## What Changes

- Service-name internal DNS records SHALL resolve to the firewall's `natIp` (the
  LAN-side DNAT ingress) instead of the provider's zone-side container IP.
- `firewall.exposeService()` already returns `natIp`; caddy's `on_install` SHALL route
  `natIp` (not the container IP) into `dns_internal.registerRecord()`.
- `natIp` SHALL be persisted to caddy's module config (a derived `nat_ip` value) so the
  later `public_web` `add_route` handler — which runs after `on_install`, when the
  firewall result is out of scope — can register each route's internal DNS record to the
  same `natIp`.
- Container **hostname** records (inter-service identity, e.g. `caddy.<internal-domain>`)
  are unchanged — they keep the container's zone-side IP.
- External DNS registration is unchanged — it keeps the firewall's external IP.
- No manifest or capability-interface changes: `dns_internal.registerRecord()` already
  accepts any IP as the record value.

## Capabilities

### New Capabilities

<!-- none -->

### Modified Capabilities

<!-- none: no spec-level requirement change to a capability contract; this is a
     provider-side (caddy) reconcile fix routed through existing capability calls. -->

## Impact

- `modules/caddy/scripts/setup-network.ts` — pass `natIp` to `dns_internal`; persist to `config.nat_ip`.
- caddy's `public_web` `add_route` handler — read `config.nat_ip`; pass to `dns_internal`.
- No change to `dns_internal` / `DnsRecordRequest`, the resolver modules, external DNS, or manifests.

**Open question (single-firewall assumption):** all `dmz`/`app`/`secure` services share
one `natIp` today because one firewall bridges internal ↔ segmented zones. A second
firewall instance (e.g. a dedicated box for `secure`) would need per-zone `natIp`
storage. For a service deployed directly in the `internal` zone, the container IP is
already correct (no NAT hop) — the internal-zone firewall path should return the
container IP as its `natIp`.
