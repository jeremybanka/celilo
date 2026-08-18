// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Caddy Web Server module.
 *
 * Caddy reverse proxy with automatic HTTPS via HTTP-01 ACME challenges. Uses dns_registrar to register its hostname. Provides public_web capability for HTTPS ingress.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 *
 * Emitted as a `type` alias rather than an `interface` so it satisfies the
 * `Record<string, unknown>` constraint on `defineHook<Config>`: TypeScript
 * gives type aliases an implicit index signature but withholds one from
 * interfaces (which can be declaration-merged). See v2/issues.
 */
export type CaddyConfig = {
  // Module-owned variables (from variables.owns)
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Proxmox node for VM/LXC deployment (auto-derived from container service, not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service, not needed for machine deployments) */
  lxc_template?: string;
  /** Linux hostname for the Caddy LXC container (used by Terraform).
Distinct from the public web FQDNs in `hostnames` — this is just
the kernel-level hostname Proxmox sets on the container.
 */
  hostname: string;
  /** FQDNs this Caddy instance serves (e.g. ["www.example.com", "celilo.computer"]).
The first entry is the canonical default — routes that don't pick a hostname
attach to it. Each FQDN must be in some dns_registrar's managed_domains.
 */
  hostnames: unknown[];
  /** Email address for Let's Encrypt notifications and ACME contact */
  acme_email: string;
  /** Custom ACME CA directory URL (e.g., for Pebble test server) */
  acme_ca: string;
};
