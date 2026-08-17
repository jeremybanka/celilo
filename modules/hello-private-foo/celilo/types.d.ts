// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Hello Private Foo module.
 *
 * Throwaway single-page site used by the caddy-internal e2e test. Publishes one static HTML file at a configurable path via the private_web capability. Not a production module.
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
export type HelloPrivateFooConfig = {
  // Module-owned variables (from variables.owns)
  /** URL path this site mounts at (no trailing slash) */
  path: string;
};
