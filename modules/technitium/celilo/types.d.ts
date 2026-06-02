// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Technitium DNS Server module.
 *
 * Internal DNS resolver and authoritative server for split-horizon DNS. Provides recursive resolution and internal zone management via web UI and HTTP API.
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
export type TechnitiumConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox VM ID (auto-allocated by IPAM, not needed for machine deployments) */
  vmid?: number;
  /** Proxmox node for VM/LXC deployment (auto-derived from container service, not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service, not needed for machine deployments) */
  lxc_template?: string;
  /** IP address for container in CIDR format (auto-allocated by IPAM) */
  target_ip?: string;
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Container hostname */
  hostname: string;
  /** DNS zone Technitium is authoritative for. Set explicitly:
previously defaulted to $system:primary_domain, which silently
committed the household primary domain. Most home labs want
to think about which zone resolves internally — especially
when they manage multiple registered domains and only one of
them should be served by the internal resolver.
 */
  domain: string;
  /** Upstream DNS forwarder for external resolution */
  upstream_dns: string;

  // Imported capability variables (from variables.imports)
  /** Imported from capability: dns_registrar.domain_list */
  managed_domains: unknown;
};
