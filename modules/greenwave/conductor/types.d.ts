// Generated from manifest.yml by `conductor module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `conductor module types check`.

/**
 * Configuration shape for the GreenWave C4000XG ISP Router module.
 *
 * Manages ISP router port forwarding and network configuration via REST API. Provides isp_router capability for automated port forwarding and public IP discovery.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface GreenwaveConfig {
  // Module-owned variables (from variables.owns)
  /** Router management IP address */
  router_ip: string;
  /** User-configured port forwarding rules */
  port_forwards: unknown[];
}
