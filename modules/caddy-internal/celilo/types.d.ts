// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Caddy (fleet-only ingress) module.
 *
 * Caddy serving HTTP to the fleet and to nothing else. Internal DNS, an internally-issued certificate, no public ingress. Provides the private_web capability.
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
export type CaddyInternalConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for VM/LXC deployment (auto-derived from container service, not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service, not needed for machine deployments) */
  lxc_template?: string;
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Dedicated internal-subnet ingress IP DNAT'd to this ingress's :80/:443 (IPAM-allocated) */
  ingress_ip?: string;
  /** Linux hostname for the container (used by Terraform). Distinct from the FQDNs in `hostnames` — this is just the kernel-level hostname. */
  hostname: string;
  /** FQDNs this ingress serves. The first entry is the canonical default — `defaultHostname`, and the hostname a route attaches to when it names none. Each is registered in the fleet's INTERNAL DNS view only; none is published publicly, and asking for one that is would defeat the point. */
  hostnames: unknown[];
  /** The routes consumers have registered through `private_web`, written by the capability itself.
Deliberately NOT celilo's `web_routes` table (celilo#846). caddy DERIVES its served hostnames from every row of that table, so a private route stored there would be picked up and SERVED by the PUBLIC caddy — the exact privacy leak this module exists to prevent. Routes belong to the ingress that serves them, and celilo core holds no module business. */
  routes: unknown[];
};
