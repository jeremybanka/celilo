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
 *
 * Emitted as a `type` alias rather than an `interface` so it satisfies the
 * `Record<string, unknown>` constraint on `defineHook<Config>`: TypeScript
 * gives type aliases an implicit index signature but withholds one from
 * interfaces (which can be declaration-merged). See v2/issues.
 */
export type KnotUnboundInternalConfig = {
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
  /** DNS zone this internal resolver is authoritative for. The
module serves a primary zone for `<domain>` and answers
recursive queries for everything else via `upstream_dns`. Set
explicitly: auto-deriving from
$capability:dns_registrar.primary_domain silently committed
the household primary domain to be the internal split-horizon
zone, which most home labs want to think about deliberately
(especially when they manage multiple registered domains).
 */
  domain: string;
  /** Upstream DNS forwarder for external resolution */
  upstream_dns: string;

  // Imported capability variables (from variables.imports)
  /** Imported from capability: dns_registrar.domain_list */
  managed_domains: unknown;
};
