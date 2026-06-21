// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Forgejo Runner module.
 *
 * Self-hosted Forgejo Actions runner (host-mode) for celilo CI. Phase B of v2/FORGEJO_RUNNER.md. Consumes the forgejo server's source_forge capability to obtain a registration token, installs act_runner, and registers a host-mode runner that polls the forge for jobs. Outbound-only (no inbound exposure); lives in the dmz so egress can be allow-listed (Decision 6). v1 ships the `light` profile (unit tests / lint / publish dry-run / .deb build); the Docker-capable `builder` profile (full cele2e) is a deliberate fast-follow. Runner DEREGISTRATION on uninstall is deferred — Forgejo exposes no API/CLI for it (see ISS-0110); for now removing the module destroys the host, which stops the runner (it then shows "offline" in the forge until UI cleanup).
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
export type ForgejoRunnerConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for LXC deployment (auto-derived from container service) */
  target_node?: string;
  /** LXC template path (auto-derived from container service) */
  lxc_template?: string;
  /** Container hostname */
  hostname: string;
  /** Forgejo public hostname to register against (derived from source_forge capability) */
  forge_fqdn?: string;
  /** caddy dmz ingress IP for forge_fqdn, pinned in /etc/hosts (derived from source_forge capability) */
  forge_dmz_ip?: string;
  /** Forgejo org the runner registers under. Org-scoped registration (Decision 2) so one runner pool serves every repo in the org. */
  runner_org: string;
  /** Stable name shown in Forgejo's runner list (e.g. celilo-light-1). */
  runner_name: string;
  /** Runner profile — `light` (host-mode, no Docker; unit/lint/publish) or `builder` (Docker-capable; full cele2e). v1 ships `light`. */
  profile: string;
  /** act_runner labels. `light` advertises host-mode native; `builder` adds a celilo-builder host label so workflows can pin heavy jobs. */
  labels: string;
  /** Max concurrent jobs this runner accepts. */
  concurrency: number;
  /** Pinned act_runner release to install (downloaded from code.forgejo.org/forgejo/runner releases). Bump the default once a newer release is verified locally — same policy as forgejo_version. */
  runner_version: string;
};
