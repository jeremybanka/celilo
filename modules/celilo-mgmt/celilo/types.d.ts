// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Celilo Management Server module.
 *
 * The celilo management server itself, deployed as a celilo module. Replaces install.sh + 'celilo system init' as the bootstrap path for spinning up (or recovering) a management box. Ships the daemon, runs DB migrations, registers the host machine with itself, and (Phase 6 of v2/MANAGEMENT_AS_NETAPP.md) subscribes to build-bus events for self-update.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface CeliloMgmtConfig {
  // Module-owned variables (from variables.owns)
  /** Hostname for this management server */
  hostname: string;
  /** IP address of the host machine (auto-derived from earmarked machine or container service) */
  target_ip: string;
  /** Proxmox node (auto-derived; container-service deploys only) */
  target_node?: string;
  /** SSH user Ansible connects as (auto-derived from machine pool; default root) */
  ansible_user?: string;
  /** SQLite path for the celilo state DB. The on_install hook creates the parent directory and runs migrations. */
  db_path: string;
  /** Unix socket the local event-bus dispatcher listens on. */
  event_bus_socket: string;
  /** TCP port the build-bus webhook receiver listens on (celilo subscribers serve). */
  listen_port: number;
  /** Whether the Ansible role should install Docker. Set false on hosts where Docker is managed separately (e.g. an existing developer laptop). */
  install_docker: boolean;
  /** Whether to install Terraform. Set false on hosts that won't provision container services. */
  install_terraform: boolean;
}
