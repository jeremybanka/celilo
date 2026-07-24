## 1. Greenwave module (mostly built — close gaps)

- [ ] 1.1 Confirm manifest declares `isp-router` capability (data: router_ip; functions: get_public_ip, add_port_forward, list_port_forwards) and is config-only (no infrastructure section)
- [ ] 1.2 `scripts/router-api.ts` — shared REST client (auth cookie, get, set, guaranteed logout on error)
- [ ] 1.3 `scripts/get-public-ip.ts` — query WAN IPv4 address
- [ ] 1.4 `scripts/port-forward.ts` — `add_port_forward` / `list_port_forwards`
- [ ] 1.5 `scripts/validate-config.ts` (`validate_config` hook) and `scripts/health-check.ts` (`health_check` hook)

## 2. User-configured port forwards (unshipped)

- [ ] 2.1 Add `port_forwards` array to module config and apply on deploy alongside capability-requested forwards
- [ ] 2.2 Conflict detection: reject duplicate external-port+protocol; warn on existing non-managed router rules

## 3. Caddy integration + network hop (blocked item)

- [ ] 3.1 Caddy deploy requests 80/443 forwards from `isp-router` and reads the public IP
- [ ] 3.2 Register the public-IP A record at authoritative DNS (nsupdate/TSIG or dns capability)
- [ ] 3.3 Resolve the router→container DNAT hop so forwards to a `dmz`-zone Caddy reach it via the firewall's `natIp` (design change, not a topology cheat)

## 4. Verify

- [ ] 4.1 `bun test`
- [ ] 4.2 `get_public_ip` returns the WAN IP; `list_port_forwards` parses existing rules
- [ ] 4.3 End-to-end: deploy caddy → forwards created → DNS → certificate → `curl https://<domain>` from the public path succeeds
- [ ] 4.4 Update `apps/celilo/CELILO_CORE_MODULES.md`
