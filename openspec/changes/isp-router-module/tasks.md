## Status

**~91% done (10/11 implementation tasks).** Archive candidate: **NO** (task 2.1 partial).
The greenwave module is built and shipped, but the design evolved: instead of a standalone
`isp-router` capability, the router driver is exposed as the **`firewall`** capability
(zone `internal`, `has_external: true`) plus a **`dhcp_server`** capability. The
isp-router REST functions (`getPublicIp`/`addPortForward`/`listPortForwards`) live in
`isp-router-functions.ts` and back the firewall capability. The one real gap: the
user-configured `port_forwards` config field is declared but never applied on deploy.
Evidence:
- `modules/greenwave/manifest.yml:8-27` — provides `firewall` + `dhcp_server` (not `isp-router`).
- `modules/greenwave/scripts/firewall-functions.ts:35-58` — `exposeService` creates the
  forward and returns `{ externalIp, natIp: opts.internalIp }`.
- `modules/greenwave/scripts/isp-router-functions.ts:64-81` — port-forward conflict detection.

## 1. Greenwave module (mostly built — close gaps)

- [x] 1.1 Confirm manifest declares `isp-router` capability ... config-only — DONE (superseded): manifest declares `firewall` + `dhcp_server` capabilities (not `isp-router`), config-only with no `infrastructure` section — `modules/greenwave/manifest.yml:8-27`. The router driver functions are exposed *through* the firewall capability (`firewall-functions.ts`).
- [x] 1.2 `scripts/router-api.ts` — shared REST client (auth cookie, get, set, guaranteed logout on error) — done: `modules/greenwave/scripts/router-api.ts` (+ `router-api.test.ts`).
- [x] 1.3 `scripts/get-public-ip.ts` — query WAN IPv4 — DONE (renamed): `getPublicIp` lives in `modules/greenwave/scripts/isp-router-functions.ts:57` (backed by router-api). No separate `get-public-ip.ts` file.
- [x] 1.4 `scripts/port-forward.ts` — add/list — DONE (renamed): `addPortForward`/`listPortForwards` in `isp-router-functions.ts:61,104`, with a persisted registry in `scripts/port-forward-registry.ts`. No separate `port-forward.ts` file.
- [x] 1.5 `validate-config.ts` + `health-check.ts` hooks — done: both exist and are declared — `manifest.yml:63-69`, `scripts/validate-config.ts`, `scripts/health-check.ts` (+ tests).

## 2. User-configured port forwards (unshipped)

- [x] 2.1a `port_forwards` array declared in module config — done: `manifest.yml:40-45`, `celilo/types.d.ts:24`.
- [ ] 2.1b Apply user-configured `port_forwards` on deploy alongside capability-requested forwards — NOT-DONE: no `on_install`/deploy hook applies them. The manifest has only `validate_config` + `health_check`; `health-check.ts:107-143` verifies forwards from the **registry** (populated by `exposeService`), never from `config.port_forwards`. The declared field is inert.
- [x] 2.2 Conflict detection: reject duplicate external-port+protocol; warn on existing non-managed rules — done: `isp-router-functions.ts:64-81` throws on a duplicate external-port+protocol pointing elsewhere; identical rule is idempotent.

## 3. Caddy integration + network hop (blocked item)

- [x] 3.1 Caddy deploy requests 80/443 forwards from `isp-router` and reads the public IP — done: `modules/caddy/scripts/setup-network.ts:206-216` calls `firewall.exposeService({ ports: [80,443] })`; greenwave's `exposeService` creates the forwards and returns `externalIp`.
- [x] 3.2 Register the public-IP A record at authoritative DNS — done: `setup-network.ts:225` `dns_registrar.registerHost({ fqdn, ip: publicIp })`.
- [x] 3.3 Resolve the router→container DNAT hop via the firewall's `natIp` — DONE (superseded): `firewall.exposeService` now returns `natIp`; for greenwave (the `internal`-zone firewall) `natIp = opts.internalIp` (`firewall-functions.ts:58`) — the router forwards directly, no extra hop. The dmz/segmented-zone case is handled by the internal-zone-service-dns change via `zoneRoutableValue` split-horizon views.

## 4. Verify

- [x] 4.1 `bun test` — automated unit coverage exists: `router-api.test.ts`, `isp-router-functions.test.ts`, `port-forward-registry.test.ts`, `validate-config.test.ts`, `health-check.test.ts`. (Full suite not run here.)
- [x] 4.2 `get_public_ip` returns the WAN IP; `list_port_forwards` parses existing rules — covered by `isp-router-functions.test.ts` / `router-api.test.ts`.
- [ ] 4.3 End-to-end: deploy caddy → forwards → DNS → cert → public `curl https://<domain>` — (manual/runtime — not verified here). Partial automated coverage of the forward step: `modules/greenwave/e2e/greenwave-port-forward.test.ts:13` ("forwards ports from ISP external to internal machines").
- [x] 4.4 Update `apps/celilo/CELILO_CORE_MODULES.md` — done: `CELILO_CORE_MODULES.md:24` documents greenwave (provides `firewall`, `dhcp_server`).
