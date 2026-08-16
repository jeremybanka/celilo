/**
 * @celilo/capabilities - capability ABI contract versions
 *
 * Each capability has a contract version that the framework owns and
 * bumps manually when the interface changes. Module manifests declare
 * the version they were authored against (`provides[X].version` /
 * `requires[X].version`); the framework refuses to publish a manifest
 * whose claimed version disagrees with this registry, and `system
 * audit` flags installed modules whose manifest version is
 * incompatible with the runtime.
 *
 * This is the manual-semver alternative to hashing the TypeScript
 * interface — the false-negative risk ("forgot to bump") is mitigated
 * by a CI check that compares interface AST hashes against an expected
 * fixture (see `capability-contract.test.ts`).
 *
 * Bump rules (CELILO_UPDATE D4):
 *   patch — doc-only, comments
 *   minor — new method (additive from a consumer's view), new optional
 *           fields on requests/results, widened parameter unions on
 *           consumers' side
 *   major — removed method, renamed method, narrowed parameter type,
 *           changed return type shape (field renamed/removed)
 *
 * When a capability's interface changes:
 *   1. update the `Capability` interface in its TS file
 *   2. bump the matching entry below
 *   3. update the AST-hash fixture (run the contract-coverage test)
 */

import type { KnownCapabilityName } from './capability-registry';

/**
 * Map of capability name → semver version of its interface contract.
 *
 * Stable JSON-friendly shape. Module manifests' YAML `version: 1.0.0`
 * fields parse to these strings.
 */
export const CAPABILITY_CONTRACT_VERSIONS = {
  // These match the highest version currently claimed by any in-repo
  // module manifest. Bumping requires updating consumers + providers
  // in the same PR (strict-publish will reject mismatched manifests).
  public_web: '3.1.0',
  idp: '1.2.0',
  dns_registrar: '4.0.0',
  firewall: '1.0.0',
  source_forge: '1.0.0',
  registry_publish: '1.0.0',
  dhcp_server: '1.0.0',
  dns_internal: '1.0.0',
  external_web: '1.0.0',
  notification: '1.0.0',
  control_plane_vpn: '1.0.0',
  private_web: '1.0.0',
  cross_module_read: '1.0.0',
} as const satisfies Record<KnownCapabilityName, string>;

export type CapabilityContractVersion =
  (typeof CAPABILITY_CONTRACT_VERSIONS)[keyof typeof CAPABILITY_CONTRACT_VERSIONS];

/**
 * Parse a semver string into [major, minor, patch]. Tolerates leading
 * `v`, pre-release suffixes (`-beta.1`), and build metadata (`+sha`).
 * Mirrors the parser used by `compareSemver` in audit/cli-version.ts.
 */
export function parseContractVersion(v: string): [number, number, number] {
  const stripped = v.replace(/^v/, '').split('-')[0].split('+')[0];
  const parts = stripped.split('.').map((n) => Number.parseInt(n, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

export type CompatibilityResult =
  | { compatible: true }
  | {
      compatible: false;
      reason:
        | 'major_mismatch_higher' // claimed major > expected
        | 'major_mismatch_lower' // claimed major < expected
        | 'minor_mismatch_higher' // claimed minor > provider's
        | 'caller_minor_too_old'; // consumer requires features the provider hasn't shipped
    };

/**
 * Check whether a runtime/contract version satisfies the version
 * claimed by a module's manifest. Direction matters:
 *
 * - **Provider check** (`compareProviderToRuntime`): the framework
 *   expects a version, the provider's manifest claims a version. They
 *   must match exactly on major; minor mismatches mean the framework
 *   added methods the provider may not implement (BLOCKED) — the
 *   provider needs a rebuild.
 *
 * - **Consumer check** (`compareConsumerToProvider`): a consumer
 *   declares it requires version V; the provider provides version P.
 *   `P.major === V.major` is required (no breaking changes); `P.minor
 *   >= V.minor` is required (provider must have at least the methods
 *   the consumer expects).
 */
export function compareProviderToRuntime(
  providerClaim: string,
  runtime: string,
): CompatibilityResult {
  const [pMaj, pMin] = parseContractVersion(providerClaim);
  const [rMaj, rMin] = parseContractVersion(runtime);

  if (pMaj > rMaj) return { compatible: false, reason: 'major_mismatch_higher' };
  if (pMaj < rMaj) return { compatible: false, reason: 'major_mismatch_lower' };
  if (pMin > rMin) return { compatible: false, reason: 'minor_mismatch_higher' };
  // pMin <= rMin: provider was built against an older or equal SDK; framework
  // is backward-compatible within a major version, so this is fine.
  return { compatible: true };
}

export function compareConsumerToProvider(
  consumerRequires: string,
  providerProvides: string,
): CompatibilityResult {
  const [cMaj, cMin] = parseContractVersion(consumerRequires);
  const [pMaj, pMin] = parseContractVersion(providerProvides);

  if (cMaj !== pMaj) {
    return {
      compatible: false,
      reason: cMaj > pMaj ? 'major_mismatch_higher' : 'major_mismatch_lower',
    };
  }
  if (cMin > pMin) return { compatible: false, reason: 'caller_minor_too_old' };
  return { compatible: true };
}
