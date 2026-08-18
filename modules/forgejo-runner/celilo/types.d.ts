// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Forgejo Runner module.
 *
 * Self-hosted Forgejo Actions runner (host-mode) for celilo CI. Phase B of openspec/specs/forgejo-runner/spec.md. Consumes the forgejo server's source_forge capability to obtain a registration token, installs act_runner, and registers a host-mode runner that polls the forge for jobs. Outbound-only (no inbound exposure); lives in the dmz so egress can be allow-listed (Decision 6). v1 ships the `light` profile (unit tests / lint / publish dry-run / .deb build); the Docker-capable `builder` profile (full cele2e) is a deliberate fast-follow. Runner DEREGISTRATION on uninstall is still unimplemented, but NOT because Forgejo lacks an API — 15 exposes DELETE at all four scopes, so the ISS-0110 premise was wrong; see celilo#631. For now removing the module destroys the host, which stops the runner (it then shows "offline" in the forge).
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
  /** Forgejo public hostname to register against (derived from source_forge capability) */
  forge_fqdn?: string;
  /** Forgejo registration scope — which repos this runner can claim jobs from. `org` (default, Decision 2: least-privilege beyond global) serves every repo in the org named by runner_owner; `user` serves every repo owned by that user; `repo` serves one repository; `instance` serves EVERY repo on the forge, at every owner. Note `org` and `user` are siblings, not a hierarchy — an org-scoped runner is invisible to a user-namespace repo, which is celilo#627. Only `instance` spans both. */
  runner_scope: string;
  /** The org (scope `org`), user login (scope `user`), or repo owner (scope `repo`) the runner registers under. Ignored — and must be empty — for scope `instance`, which has no owner. */
  runner_owner: string;
  /** Repository name, for scope `repo` only (combined with runner_owner as `<runner_owner>/<runner_repo>`). Must be empty for every other scope. */
  runner_repo: string;
  /** Stable name shown in Forgejo's runner list (e.g. celilo-light-1). */
  runner_name: string;
  /** Runner profile — `light` (host-mode, no Docker; unit/lint/publish) or `builder` (Docker-capable; full cele2e). v1 ships `light`. */
  profile: string;
  /** act_runner labels. `light` advertises host-mode native; `builder` adds a celilo-builder host label so workflows can pin heavy jobs. */
  labels: string;
  /** Max concurrent jobs this runner accepts. */
  concurrency: number;
  /** Pinned act_runner release to install (downloaded from code.forgejo.org/forgejo/runner releases). Bump the default once a newer release is verified locally. */
  runner_version: string;
};
