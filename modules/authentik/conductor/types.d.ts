// Generated from manifest.yml by `conductor module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `conductor module types check`.

/**
 * Configuration shape for the Authentik Identity Provider module.
 *
 * Authentik identity provider with OIDC support. Deploys via Docker Compose (server, worker, PostgreSQL, Redis). Provides idp capability for OIDC client management.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface AuthentikConfig {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container hostname */
  hostname: string;
  /** Primary domain for HTTPS access (derived from dns_registrar) */
  primary_domain?: string;
  /** OIDC issuer URL — derived from primary_domain */
  auth_url?: string;
  /** Email address for the akadmin administrator account */
  admin_email: string;
  /** Authentik Docker image version tag */
  authentik_version: string;
}
