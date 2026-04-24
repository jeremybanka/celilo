// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Namecheap Dynamic DNS module.
 *
 * Manages DNS A records via Namecheap Dynamic DNS API. Simple HTTP-based updates — no browser automation or IP whitelisting required.
 *
 * Fields are derived from `variables.owns` and `variables.imports` in the
 * module manifest. Optional fields (marked with `?`) correspond to variables
 * that are neither `required: true` nor have a `default:` value.
 */
export interface NamecheapConfig {
  // Module-owned variables (from variables.owns)
  /** Primary domain name (e.g., example.com) */
  primary_domain: string;
  /** Extra domains to keep updated via Namecheap DDNS (each needs its own password in additional_ddns_passwords) */
  additional_domains?: unknown[];
}
