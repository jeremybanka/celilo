// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Generic cPanel/SSH Hosting Provider module.
 *
 * Publishes static sites to a cPanel/SSH web host that celilo deploys to but does NOT govern (the host owns the domain, its DNS, its TLS, and its web server). Provides the external_web capability.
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
export type GenericCpanelHostingProviderConfig = {
  // Module-owned variables (from variables.owns)
  /** Optional map of hostname → absolute document root path. Leave empty on a cPanel host: the docroot is read from ~/.cpanel/userdata/<hostname>. */
  docroot_overrides: Record<string, unknown>;
  /** What this provider has published and for whom, written by the capability itself.
A ledger exists here and nowhere else because this provider's state is OFF-FLEET: the files sit in a docroot on a host celilo does not govern, and a directory on someone else's cPanel account carries no record of which module asked for it. Without this, removing a consumer would leave its site published under the host's domain forever, with nothing anywhere naming what to delete (openspec/changes/consumer-removal-cleanup). */
  publications: unknown[];
};
