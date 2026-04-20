// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Internal DNS Resolver (Knot + Unbound) module.
 *
 * Internal split-horizon DNS using Knot (authoritative) and Unbound (recursive). Lighter-weight alternative to Technitium — no .NET runtime, plain apt packages.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface KnotUnboundInternalConfig {
  // Module-owned variables (from variables.owns)
  /** Proxmox VM ID (auto-allocated by IPAM, not needed for machine deployments) */
  vmid?: number;
  /** Proxmox node for VM/LXC deployment */
  target_node?: string;
  /** LXC template path */
  lxc_template?: string;
  /** IP address for container in CIDR format (auto-allocated by IPAM) */
  target_ip?: string;
  /** Gateway IP address */
  gateway?: string;
  /** VLAN tag */
  vlan?: number;
  /** Container hostname */
  hostname: string;
  /** DNS zone served authoritatively (derived from dns_registrar capability) */
  primary_zone?: string;
  /** Upstream DNS forwarder for external resolution */
  upstream_dns: string;
}
