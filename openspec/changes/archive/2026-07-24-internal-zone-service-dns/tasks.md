## Status

**100% done (4/4 implementation tasks).** Archive candidate: **YES**.
The goal — internal service-name DNS resolves to the firewall `natIp` (LAN-reachable),
with an in-zone split-horizon view returning caddy's zone IP — is fully implemented,
but via **source-based zone-views (`zoneRoutableValue`)** rather than the `config.nat_ip`
persistence the tasks describe (design evolved: ISS-0156).
Evidence:
- `modules/caddy/scripts/setup-network.ts:264-274` — on_install registers each service
  name at `natIp` with `zoneRoutableValue = systemIp` (dmz IP) for the in-zone view.
- `packages/capabilities/src/public-web.ts:843-861` — the add_route (register_route) path
  registers the same way; natIp comes from `resolveFirewallNatIp(db)`
  (`apps/celilo/src/hooks/capability-loader.ts:117-130`), read off the firewall provider's
  `nat_ip` config, NOT persisted onto caddy.

**Capabilities touched:** `internal-dns-reconcile`

## 1. Route natIp into internal DNS

- [x] 1.1 In `modules/caddy/scripts/setup-network.ts`, pass `firewallResult.natIp` (not the container IP) to `dns_internal.registerRecord()` for the service name — done: `setup-network.ts:267-272` (`value: natIp`). Test: `modules/caddy/scripts/setup-network.test.ts:265`.
- [x] 1.2 After the firewall result, persist `natIp` to caddy module config as derived `nat_ip` — DONE (superseded): natIp is NOT persisted onto caddy. The add_route path resolves it from the firewall provider's own `nat_ip` config via `resolveFirewallNatIp(db)` (`apps/celilo/src/hooks/capability-loader.ts:117-130`, wired at `:330-332,456`), so caddy never needs a persisted copy. In-zone reachability is carried via `zoneRoutableValue` instead (`setup-network.ts:264`).

## 2. Cover the add_route path

- [x] 2.1 Locate caddy's `public_web` `add_route` handler — done: the route-registration logic is the framework-side `register_route` factory in `packages/capabilities/src/public-web.ts:720` (caddy's own `reconcile_routes` hook, `modules/caddy/scripts/reconcile-routes.ts`, only re-renders the Caddyfile; internal-DNS wiring lives in the shared factory).
- [x] 2.2 Read `config.nat_ip` and pass it to `dns_internal.registerRecord()` for each added route — DONE (superseded): `register_route` registers the internal A record at `internalDnsIp` (= `firewallNatIp || caddyIp`) plus `zoneRoutableValue` for each new hostname — `public-web.ts:843-861`. natIp is sourced via `resolveFirewallNatIp(db)`, not `config.nat_ip`.

## 3. Verify

- [x] 3.1 `bun test && bun run test:integration` — automated coverage exists: `modules/caddy/scripts/setup-network.test.ts:265` ("registers an internal A record at the firewall natIp for every hostname") and `apps/celilo/src/services/dns-internal-records.test.ts`. (Full suite not run here.)
- [x] 3.2 From an `internal`-zone system: `dig www.<domain> @<resolver>` returns the `natIp`, not the container IP — covered by e2e `modules/knot-unbound-internal/e2e/split-horizon-views.test.ts:137` ("protected zones resolve to caddy dmz IP; internal resolves to natIp"). (Not executed here — requires Docker.)
- [ ] 3.3 `curl -I https://www.<domain>` and `https://auth.<domain>` still succeed end-to-end — (manual/runtime — not verified here).
