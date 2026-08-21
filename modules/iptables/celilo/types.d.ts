// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the iptables Firewall module.
 *
 * Manages iptables firewall rules and NAT. Provides firewall capability for cross-VLAN port exposure with recursive upstream delegation.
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
export type IptablesConfig = {
  // Module-owned variables (from variables.owns)
  /** Firewall SSH management IP (e.g., 192.168.0.254) */
  firewall_ip: string;
  /** NAT IP for port-forwarded traffic on the internal network (e.g., 192.168.0.253) */
  nat_ip: string;
  /** Interfaces celilo understood at the last clean converge (comma-separated). Written by celilo, not the operator. */
  interface_baseline?: string;
  /** Last-known interface-to-zone assignments (comma-separated interface=zone pairs). Written by celilo so link-down interfaces retain their policy; not set by the operator. */
  interface_zone_map?: string;
  /** Declared zone carrying this firewall's default route */
  upstream_zone: string;
  /** Tuple-scoped access from known downstream networks to services on the otherwise isolated upstream transit network */
  upstream_access_rules: unknown[];
  /** Zones this firewall has interfaces on */
  zones: unknown[];
  /** Current NAT port mappings (managed by capability functions) */
  nat_rules: unknown[];
};
