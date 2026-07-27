## Why

With dns-external serving authoritative DNS and Caddy handling HTTPS, the last missing
piece is routing internet traffic to the home lab through the ISP router (a GreenWave
C4000XG) that owns port-forwarding, DHCP, and DNS host mappings at the network edge.
The reference implementation already automates this over the router's REST API; this
change wraps it as a `greenwave` module providing an `isp-router` capability so Caddy's
deploy can request its own port forwards and public IP with no manual router steps.

**Already partially built (per the design doc's success criteria):** the greenwave
module imports and validates credentials; `get_public_ip`, `list_port_forwards`, and
conflict detection work; caddy's `on_install` registers the DNS A record; health checks
pass. **Unshipped remainder scoped here:** user-configured port forwards (design only),
and the blocking network-architecture issue where the router silently rejects port
forwards to a Caddy container on the `dmz` zone-side network because the router only
DNATs to its own LAN subnet. The end-to-end internet reachability depends on resolving
that hop.

## What Changes

- New `greenwave` module (config-only, no Terraform-provisioned infrastructure — the
  router already exists) provides the `isp-router` capability.
- Capability functions `get_public_ip()`, `add_port_forward(opts)`, `list_port_forwards()`
  driven from the management system over the router's REST API (auth cookie → get/set →
  logout), never SSH.
- Port-forward and DNS-registration work runs as TypeScript hooks on the management
  system (the only host that can reach the router), not as Ansible tasks on the deployed
  container that cannot route to the router.
- User-configured port forwards (stored in module config) applied on deploy alongside
  capability-requested forwards, with conflict detection (duplicate external-port+protocol;
  clashes with existing non-managed router rules).
- Resolve the `dmz`-zone-side forwarding gap so the router can DNAT inbound 80/443 to the
  Caddy container's reachable ingress (via the firewall's `natIp`), completing the chain.

## Capabilities

### New Capabilities

- `isp-router`: manage ISP-router port forwarding and report the WAN public IP via the
  router REST API, consumable by modules (e.g. Caddy) that need inbound internet ingress.

### Modified Capabilities

<!-- none -->

## Impact

- New `modules/greenwave/` (manifest, schemas, `scripts/router-api.ts`,
  `scripts/get-public-ip.ts`, `scripts/port-forward.ts`, `scripts/validate-config.ts`,
  `scripts/health-check.ts`, README).
- Caddy: a `container_created`/`on_install` path that requests port forwards and
  registers the public-IP A record.
- Network architecture: the router→container DNAT hop for `dmz`-zone services.
- `apps/celilo/CELILO_CORE_MODULES.md` updated for the new module + capability.
