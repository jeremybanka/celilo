// Generated from manifest.yml by `conductor module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `conductor module types check`.

/**
 * Configuration shape for the iptables Firewall module.
 *
 * Manages iptables firewall rules and NAT. Provides firewall capability for cross-VLAN port exposure with recursive upstream delegation.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface IptablesConfig {
  // Module-owned variables (from variables.owns)
  /** Firewall SSH management IP (e.g., 192.168.0.254) */
  firewall_ip: string;
  /** NAT IP for port-forwarded traffic on the internal network (e.g., 192.168.0.253) */
  nat_ip: string;
  /** Zones this firewall has interfaces on */
  zones: string;
  /** Current NAT port mappings (managed by capability functions) */
  nat_rules: unknown[];
}
