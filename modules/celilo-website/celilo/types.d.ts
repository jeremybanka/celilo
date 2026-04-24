// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Celilo Website module.
 *
 * Public documentation site for the Celilo project, served as a static Astro site via Caddy on celilo.computer.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface CeliloWebsiteConfig {
  // Module-owned variables (from variables.owns)
  /** Custom domain this site serves on (must be managed by dns_registrar) */
  domain: string;
}
