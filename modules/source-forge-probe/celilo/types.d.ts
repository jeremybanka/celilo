// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the source_forge Probe module.
 *
 * E2E probe for openspec/specs/forgejo-runner/spec.md Phase A. Its on_install hook calls the source_forge capability (issue_runner_token + revoke_runner) against the deployed Forgejo and writes the issued token to a marker file the e2e reads — verifying the capability's real Forgejo API contract before the forgejo-runner module (Phase B) is built on top of it. Hostless: runs only a hook on the management host (like namecheap), no infrastructure of its own.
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
export type SourceForgeProbeConfig = {
  // Module-owned variables (from variables.owns)
  /** owner/name repo to register (e2e only); unset skips registerRepo */
  register_repo?: string;
  /** Dummy publish token registerRepo sets as the repo secret (e2e only) */
  register_token?: string;
};
