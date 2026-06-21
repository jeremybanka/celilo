// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Forgejo Builder module.
 *
 * VM-based, Docker-capable Forgejo Actions runner for celilo's build + publish pipeline (FORGEJO_CI_PUBLISH.md Phase 2). The heavier sibling of forgejo-runner: where the `light` runner is a host-mode LXC for unit/lint jobs, the builder is a real-kernel VM (requires.system.type: vm — the first consumer of VM_INFRA_TYPE.md) with Docker, so it can run hermetic release builds and the full cele2e suite. Consumes source_forge for a registration token (same as forgejo-runner) and registers a multi-label runner: `docker` for hermetic per-build jobs, `native` for cele2e (which drives the host's Docker directly — no docker-in-docker). Lives in the dmz, outbound-only, so egress can be allow-listed. Deregistration on uninstall is deferred (ISS-0110), same as forgejo-runner.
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
export type ForgejoBuilderConfig = {
  // Module-owned variables (from variables.owns)
  /** Proxmox node for VM deployment (auto-derived from container service) */
  target_node?: string;
  /** Cloud-init VM template to clone (auto-derived from the container service's vm_template). Built once per node — see v2/PROXMOX_VM_TEMPLATE.md. Required: deploying against a service with no VM template configured fails loudly. */
  vm_template: string;
  /** VM hostname */
  hostname: string;
  /** Forgejo public hostname to register against (derived from source_forge capability) */
  forge_fqdn?: string;
  /** caddy dmz ingress IP for forge_fqdn, pinned in /etc/hosts (derived from source_forge capability) */
  forge_dmz_ip?: string;
  /** Forgejo org the runner registers under. Org-scoped so one builder pool serves every repo in the org (celilo + lunacycle). */
  runner_org: string;
  /** Stable name shown in Forgejo's runner list (e.g. celilo-builder-1). */
  runner_name: string;
  /** act_runner labels. Multi-label by default: `docker` runs jobs in a fresh container (hermetic release/publish builds — release.yml pins this); `celilo-builder:host` runs jobs on the VM itself (cele2e, which drives the host's Docker — cele2e-nightly.yml pins this). A DISTINCT host-mode label (not bare `native`, which the light forgejo-runner also advertises) so the light runner never grabs heavy cele2e jobs it can't run (ISS-0129 D4). */
  labels: string;
  /** Max concurrent jobs this builder accepts. */
  concurrency: number;
  /** Pinned act_runner release to install (from code.forgejo.org/forgejo/runner releases). Bump the default once a newer release is verified locally. */
  runner_version: string;
};
