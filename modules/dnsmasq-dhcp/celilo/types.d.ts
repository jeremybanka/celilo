// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the dnsmasq Internal DHCP module.
 *
 * Runs a DHCP-only dnsmasq service on a routed internal interface. The module owns the complete managed dnsmasq fragment and provides the zone-scoped dhcp_server capability so internal DNS can change the addresses and domain handed to clients without modifying an upstream consumer router.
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
export type DnsmasqDhcpConfig = {
  // Module-owned variables (from variables.owns)
  /** SSH management IP of the host running dnsmasq. Explicit rather than a $machine derivation so this config-only service can intentionally coexist on a machine earmarked to the firewall module. */
  server_ip: string;
  /** Interface serving the internal DHCP broadcast domain */
  interface: string;
  /** Internal network CIDR, read from celilo system configuration */
  subnet?: string;
  /** Gateway address handed to internal clients */
  gateway?: string;
  /** First dynamically leased address; choose a range outside infrastructure IPAM */
  pool_start: string;
  /** Last dynamically leased address; choose a range outside infrastructure IPAM */
  pool_end: string;
  /** DNS server addresses handed to DHCP clients */
  dns_servers: unknown[];
  /** Local domain suffix handed to DHCP clients */
  domain_name: string;
  /** dnsmasq lease duration such as 12h, 30m, or 1d */
  lease_time: string;
};
