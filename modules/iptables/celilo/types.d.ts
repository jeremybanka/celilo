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
  /** Zones this firewall has interfaces on */
  zones: unknown[];
  /** Current NAT port mappings (managed by capability functions) */
  nat_rules: unknown[];
  /** Network zones this firewall provides by segmenting the internal LAN. Each entry is an object {zone, subnet, gateway?, vlan?} for a zone in {dmz, app, secure}. On deploy, on_install writes these to system config (network.<zone>.subnet/gateway/vlan) so celilo can place modules in and infer machine zones for them. `internal` and `secure-mgmt` are NOT listed here — `internal` is the semi-trusted LAN, and `secure-mgmt` is celilo's own control-plane network; both are discovered at management install (see openspec/specs/progressive-zone-disclosure/spec.md). */
  provided_networks: unknown[];
};
