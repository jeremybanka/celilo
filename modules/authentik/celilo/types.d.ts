// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Authentik Identity Provider module.
 *
 * Authentik identity provider with OIDC support. Deploys via Docker Compose (server, worker, PostgreSQL, Redis). Provides idp capability for OIDC client management.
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
export type AuthentikConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container hostname */
  hostname: string;
  /** Domain Authentik registers `auth.<domain>` on. Must be a domain
managed by your dns_registrar provider. This is the canonical
OIDC issuer URL — every consuming module (lunacycle, etc.)
validates tokens against `https://auth.<domain>`, so changing
it after deploys exist will break those integrations until
they redeploy. Set explicitly: auto-deriving from
$capability:dns_registrar.primary_domain silently committed
the household primary domain to Authentik on every install.
 */
  domain: string;
  /** OIDC issuer URL — derived from `domain` */
  auth_url?: string;
  /** caddy's DMZ ingress IP, pulled from the public_web provider so it can be re-exposed in the idp capability data (ISS-0095). In-zone idp consumers pin auth.<domain> → this IP in /etc/hosts to reach the reverse proxy. */
  caddy_dmz_ip?: string;
  /** Email address for the akadmin administrator account */
  admin_email: string;
  /** Authentik Docker image version tag */
  authentik_version: string;
};
