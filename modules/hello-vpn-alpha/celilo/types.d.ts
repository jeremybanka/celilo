// Generated from manifest.yml by `celilo module types generate`.
// Do not edit by hand. Run the command again after changing `variables.owns`.
// CI enforces this file stays in sync via `celilo module types check`.

/**
 * Configuration shape for the Hello VPN Alpha module.
 *
 * Throwaway control_plane_vpn consumer used by the wireguard-manager e2e test. Enrols one peer through the capability. Not a production module.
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
export type HelloVpnAlphaConfig = {
  // Module-owned variables (from variables.owns)
  /** The peer's WireGuard public key (base64, 44 chars) */
  client_public_key: string;
  /** The address to enrol, which MUST come from the provider's `client_pool`. The provider rejects anything outside it; that rejection is a trust boundary rather than an expected path. */
  client_address: string;
  /** Human-readable label for the enrolled device */
  client_label: string;
};
