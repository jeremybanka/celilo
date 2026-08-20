// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Celilo Canary module.
 *
 * A small, persistent fleet canary. Celilo provisions an nginx LXC in the DMZ, checks it through the standard probe primitive, and publishes it only through the fleet-only private_web ingress.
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
export type CeliloCanaryConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived) */
  target_node?: string;
  /** LXC template path (auto-derived) */
  lxc_template?: string;
  /** Gateway address (auto-derived from the selected zone) */
  gateway?: string;
  /** VLAN tag (auto-derived from the selected zone) */
  vlan?: number;
  /** Linux hostname for the canary container */
  hostname: string;
  /** HTTP port nginx listens on inside the container */
  listen_port: number;
  /** Path registered with the fleet-only private_web ingress */
  route_path: string;
};
