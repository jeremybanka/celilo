// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Celilo apt Repository module.
 *
 * Debian apt repository serving the celilo package at apt.celilo.computer.
 * Runs reprepro + a small Bun HTTP server exposing the apt_publish capability
 * (authenticated POST to drop .debs into incoming/ and trigger
 * reprepro processincoming).
 * 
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
export type CeliloAptRepoConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Public hostname for the apt repo (FQDN served by Caddy) */
  hostname: string;
  /** Internal hostname for the LXC (DNS + Ansible inventory) */
  container_hostname: string;
  /** Port the Bun HTTP server listens on inside the container */
  internal_port: number;
};
