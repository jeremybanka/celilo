// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Forgejo module.
 *
 * Self-hosted Forgejo git forge. Phase 1.1 of v2/CI_PIPELINE.md ships the bare deploy: Forgejo running on port 3000, accessible inside the LAN. Subsequent sub-phases of CI_PIPELINE add public_web (Caddy reverse proxy + DNS), bootstrap admin, Authentik OIDC, and firewall.exposeService for git-over-SSH on port 2222. Once stable, Phase 2 wires a forgejo-actions runner as a sibling module.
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
export type ForgejoConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container hostname */
  hostname: string;
  /** Forgejo release version to install (binary downloaded from codeberg.org/forgejo/forgejo/releases). Default tracks the latest stable Forgejo at the time the module was authored; bump by editing this default once a newer release is verified locally. */
  forgejo_version: string;
  /** Public hostname Forgejo serves on, e.g. forgejo.lab.example.com. Phase 1.2 of CI_PIPELINE wires public_web to terminate TLS at Caddy and reverse-proxy to this LXC's port 3000. Even in Phase 1.1 (no public exposure yet) we need the value baked into app.ini's ROOT_URL so generated clone URLs come out right. */
  forgejo_fqdn: string;
  /** Email for the bootstrap admin user (created in Phase 1.3). */
  admin_email: string;
  /** Username for the bootstrap admin account. After Phase 1.4 wires Authentik OIDC, this account becomes a break-glass — operators normally sign in through Authentik. Renameable if "forgejo-admin" conflicts with operator naming. */
  admin_username: string;
  /** External port for git-over-SSH. Phase 1.5 of CI_PIPELINE uses firewall.exposeService to DNAT this port to the LXC's internal port 2222. Declared early so the manifest doesn't churn between sub-phases. */
  ssh_external_port: number;
  /** OIDC issuer URL (derived from idp capability data — typically https://auth.<lab-domain>) */
  idp_auth_url?: string;
  /** caddy DMZ ingress IP for auth.<domain>, pinned in /etc/hosts (derived from idp capability data) */
  idp_dmz_ip?: string;
};
