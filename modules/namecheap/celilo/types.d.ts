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
  /** Every domain this Namecheap account manages. The first entry is the
canonical default (used by consumers that need a single domain — for
ACME contact info, default registrations, etc.). Add more via
`celilo module config set` or the cross-module ensure interview.
 */
  domains: unknown[];
}
