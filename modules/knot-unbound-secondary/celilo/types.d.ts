// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Internal DNS Secondary (Knot + Unbound) module.
 *
 * Independently hosted read-only secondary for knot-unbound-internal. Knot transfers every managed zone from the primary; Unbound serves the same split-horizon view file that the primary capability reconciles.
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
export type KnotUnboundSecondaryConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox VM ID (auto-allocated by IPAM) */
  vmid?: number;
  /** Proxmox node for LXC deployment */
  target_node?: string;
  /** LXC template path */
  lxc_template?: string;
  /** Native internal-zone address in CIDR form */
  target_ip?: string;
  /** Internal-zone gateway */
  gateway?: string;
  /** Internal-zone VLAN tag */
  vlan?: number;
  /** Container hostname */
  hostname: string;
  /** Protected-zone address DNAT'd to this secondary's DNS ports */
  dmz_ingress_ip: string;
  /** Upstream recursive resolver for names outside managed zones */
  upstream_dns: string;
  /** Native protected-zone address of the authoritative primary */
  primary_ip?: string;
  /** Authoritative transfer port on the primary */
  primary_knot_port?: number;
  /** Primary internal authoritative zone */
  domain?: string;
  /** Additional authoritative zones replicated from the primary */
  managed_domains?: unknown[];
};
