// Generated from manifest.yml by `conductor module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `conductor module types check`.

/**
 * Configuration shape for the Caddy Web Server module.
 *
 * Caddy reverse proxy with automatic HTTPS via HTTP-01 ACME challenges. Uses dns_registrar to register its hostname. Provides public_web capability for HTTPS ingress.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface CaddyConfig {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for VM/LXC deployment (auto-derived from container service, not needed for machine deployments) */
  target_node?: string;
  /** LXC template path (auto-derived from container service, not needed for machine deployments) */
  lxc_template?: string;
  /** Container hostname (canonical hostname for public_web capability) */
  hostname?: string;
  /** Primary domain for HTTPS certificates */
  primary_domain?: string;
  /** Email address for Let's Encrypt notifications and ACME contact */
  acme_email: string;
  /** Custom ACME CA directory URL (e.g., for Pebble test server) */
  acme_ca: string;
}
