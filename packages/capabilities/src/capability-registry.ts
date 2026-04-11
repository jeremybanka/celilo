/**
 * @conductor/capabilities - capability registry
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

import type { DnsRegistrarCapability } from './dns-registrar';
import type { FirewallCapability } from './firewall';
import type { IdpCapability } from './idp';
import type { PublicWebCapability } from './public-web';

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
