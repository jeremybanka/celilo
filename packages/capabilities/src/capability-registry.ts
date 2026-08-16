/**
 * @celilo/capabilities - capability registry
 *
 * Central lookup type mapping capability names (as they appear in a
 * manifest's `requires.capabilities[].name`) to their TypeScript interface
 * types. This is the glue that lets `defineHook` infer the type of
 * `context.capabilities.<name>` from the `requires:` array.
 *
 * When a new well-known capability is added, its name + interface go here.
 * The hardcoded list keeps discovery simple; dynamic extension is
 * explicitly a non-goal (see HOOK_API_V2.md Non-Goals).
 */

import type { ControlPlaneVpnCapability } from './control-plane-vpn';
import type { CrossModuleReadCapability } from './cross-module-read';
import type { DhcpServerCapability } from './dhcp-server';
import type { DnsInternalCapability } from './dns-internal';
import type { DnsRegistrarCapability } from './dns-registrar';
import type { ExternalWebCapability } from './external-web';
import type { FirewallCapability } from './firewall';
import type { IdpCapability } from './idp';
import type { NotificationCapability } from './notification';
import type { PrivateWebCapability } from './private-web';
import type { PublicWebCapability } from './public-web';
import type { RegistryPublishCapability } from './registry-publish';
import type { SourceForgeCapability } from './source-forge';

/**
 * Map of capability name → interface type.
 *
 * The `keyof CapabilityRegistry` union drives type safety for
 * `defineHook`'s `requires` and `optional` parameters.
 */
export interface CapabilityRegistry {
  public_web: PublicWebCapability;
  idp: IdpCapability;
  dns_registrar: DnsRegistrarCapability;
  firewall: FirewallCapability;
  source_forge: SourceForgeCapability;
  registry_publish: RegistryPublishCapability;
  dhcp_server: DhcpServerCapability;
  dns_internal: DnsInternalCapability;
  external_web: ExternalWebCapability;
  notification: NotificationCapability;
  control_plane_vpn: ControlPlaneVpnCapability;
  private_web: PrivateWebCapability;
  /**
   * Framework-granted privilege, not a module-provided capability. Carries
   * an empty marker shape — the live cross-module data is delivered via
   * the v1.0 contract's `cross_module_root` hook input, not via this
   * registry entry. See `cross-module-read.ts` for the rationale.
   */
  cross_module_read: CrossModuleReadCapability;
}

/**
 * Given a tuple of capability names, resolve to an object type whose keys
 * are those names and whose values are the corresponding capability
 * interfaces.
 *
 * ```typescript
 * type X = ResolveCapabilities<['public_web', 'idp']>;
 * // { public_web: PublicWebCapability; idp: IdpCapability }
 * ```
 *
 * Required capabilities (via `defineHook({ requires: [...] })`) are
 * guaranteed non-null at runtime, so this resolves to a total object type.
 * Optional capabilities use `ResolvePartialCapabilities` below, which
 * resolves to a partial type.
 */
export type ResolveCapabilities<T extends readonly (keyof CapabilityRegistry)[]> = {
  [K in T[number]]: CapabilityRegistry[K];
};

/**
 * Like `ResolveCapabilities` but each entry may be `undefined` if the
 * providing module isn't installed.
 */
export type ResolvePartialCapabilities<T extends readonly (keyof CapabilityRegistry)[]> = {
  [K in T[number]]?: CapabilityRegistry[K];
};

/**
 * Runtime list of valid capability names — must stay in sync with the
 * `CapabilityRegistry` interface keys above. The compiler can't iterate
 * an interface at runtime, so the validator (HOOK_API_V2 Phase 3) needs
 * an explicit value to check `requires.capabilities[].name` and
 * `optional.capabilities[].name` against.
 *
 * The `satisfies` clause + the `KnownCapabilityName` derivation below
 * ensure that adding a key to `CapabilityRegistry` without updating this
 * array (or vice versa) is a type error.
 */
export const KNOWN_CAPABILITY_NAMES = [
  'public_web',
  'idp',
  'dns_registrar',
  'firewall',
  'source_forge',
  'registry_publish',
  'dhcp_server',
  'dns_internal',
  'external_web',
  'notification',
  'control_plane_vpn',
  'private_web',
  'cross_module_read',
] as const satisfies readonly (keyof CapabilityRegistry)[];

/** Union of valid capability names, derived from the runtime list. */
export type KnownCapabilityName = (typeof KNOWN_CAPABILITY_NAMES)[number];

/**
 * Type-level guarantee that `KNOWN_CAPABILITY_NAMES` covers every key
 * in `CapabilityRegistry`. If a new capability is added to the registry
 * without updating the array, this assignment fails to compile.
 */
type _CompleteCoverage = Exclude<keyof CapabilityRegistry, KnownCapabilityName> extends never
  ? true
  : false;
const _CAPABILITY_REGISTRY_IS_COMPLETE: _CompleteCoverage = true;
void _CAPABILITY_REGISTRY_IS_COMPLETE;
