// Generated from manifest.yml by `conductor module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `conductor module types check`.

/**
 * Configuration shape for the Technitium DNS Server module.
 *
 * Internal DNS resolver and authoritative server for split-horizon DNS. Provides recursive resolution and internal zone management via web UI and HTTP API.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface TechnitiumConfig {
  // Module-owned variables (from variables.owns)
  /** Proxmox VM ID (auto-allocated by IPAM, not needed for machine deployments) */
  vmid?: number;
  /** Proxmox node for VM/LXC deployment (auto-derived from container service, not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service, not needed for machine deployments) */
  lxc_template?: string;
  /** IP address for container in CIDR format (auto-allocated by IPAM) */
  container_ip?: string;
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Container hostname */
  hostname: string;
  /** DNS zone Technitium is authoritative for (defaults to system primary_domain) */
  primary_zone?: string;
  /** Upstream DNS forwarder for external resolution */
  upstream_dns: string;
}
