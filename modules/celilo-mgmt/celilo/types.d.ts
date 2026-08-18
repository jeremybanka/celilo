// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Celilo Management Server module.
 *
 * The celilo management server itself, deployed as a celilo module. Replaces install.sh + 'celilo system init' as the bootstrap path for spinning up (or recovering) a management box. Ships the daemon, runs DB migrations, registers the host machine with itself, and (Phase 6 of openspec/specs/management-as-module/spec.md) subscribes to build-bus events for self-update.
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
export type CeliloMgmtConfig = {
  // Module-owned variables (from variables.owns)
  /** Hostname for this management server */
  hostname: string;
  /** Proxmox node (auto-derived; container-service deploys only) */
  target_node?: string;
  /** SSH user Ansible connects as (auto-derived from machine pool; default root) */
  ansible_user?: string;
  /** SQLite path for the celilo state DB. Defaults to /var/celilo (= the celilo deb's CELILO_DATA_DIR), owned by and writable by the unprivileged celilo user. The on_install hook creates the parent directory and runs migrations. */
  db_path: string;
  /** Unix socket the local event-bus dispatcher listens on. */
  event_bus_socket: string;
  /** TCP port the build-bus webhook receiver listens on (celilo subscribers serve). */
  listen_port: number;
  /** Whether the Ansible role should install Docker CE from Docker's apt repo. Off by default — a management box installed via the celilo deb already has docker.io, and the role skips this when docker is present. Set true on a bare host that needs Docker CE specifically. */
  install_docker: boolean;
  /** Whether to install Terraform from HashiCorp's apt repo. Off by default — a management box doesn't need it until it first provisions a container service (Proxmox / Digital Ocean). Set true to pre-install. */
  install_terraform: boolean;
  /** Whether to install the pinned Chromium headless shell that browser-driven health checks launch. Off by default — it is ~170 MB from an external CDN, and a management box doesn't need it until a module runs a browser check. Set true to provision it; `celilo system doctor` reports its absence either way. */
  install_browser: boolean;
  /** Playwright client version the browser build is pinned to. This is the fleet's single browser-version declaration — the install, the stable symlink at /var/lib/celilo/browsers/current/chrome and the recorded descriptor all follow it. Bumping it and redeploying flips the symlink; consumers pass the stable path and are not republished. */
  playwright_version: string;
};
