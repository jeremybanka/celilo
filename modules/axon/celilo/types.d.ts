// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Axon Networks Q1000K ISP Router module.
 *
 * Manages an Axon Networks Q1000K ISP router (Brightspeed) via its TR-181 CGI API — port forwarding, public IP discovery, and DHCP DNS. Use modules/greenwave instead for the older GreenWave C4000XG.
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
export type AxonConfig = {
  // Module-owned variables (from variables.owns)
  /** Router management IP address */
  router_ip: string;
  /** User-configured port forwarding rules */
  port_forwards: unknown[];
  /** First address the router leases over DHCP (e.g. 192.168.0.2). Set together with dhcp_pool_end; leave both unset to keep the router's existing pool. */
  dhcp_pool_start?: string;
  /** Last address the router leases over DHCP (e.g. 192.168.0.150). Keep it below the range celilo's IPAM allocates from, or the router can lease an address IPAM has already assigned. */
  dhcp_pool_end?: string;
};
