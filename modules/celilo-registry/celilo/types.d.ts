// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Celilo Module Registry module.
 *
 * Module registry server implementing the Cargo sparse protocol. Stores .netapp files, serves a sparse index, and exposes a search/download API for the celilo CLI.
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
export type CeliloRegistryConfig = {
  // Module-owned variables (from variables.owns)
  /** Gateway IP address (auto-derived from zone configuration) */
  gateway?: string;
  /** VLAN tag for network (auto-derived from zone configuration) */
  vlan?: number;
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container hostname */
  hostname: string;
  /** Custom domain to serve the registry on (must be managed by dns_registrar) */
  domain: string;
  /** URL path prefix for the registry (e.g. /registry) */
  path_prefix: string;
  /** OIDC issuer URL (derived from idp capability data — typically https://auth.<lab-domain>) */
  idp_auth_url?: string;
};
