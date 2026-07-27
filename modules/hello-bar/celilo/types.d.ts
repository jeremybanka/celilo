// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Hello Bar module.
 *
 * Throwaway single-page site used by the caddy route-lifecycle e2e tests. Publishes one static HTML file at a configurable domain and path via the public_web capability. Not a production module.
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
export type HelloBarConfig = {
  // Module-owned variables (from variables.owns)
  /** Domain this site serves on (must be managed by dns_registrar) */
  domain: string;
  /** URL path this site mounts at (no trailing slash) */
  path: string;
};
