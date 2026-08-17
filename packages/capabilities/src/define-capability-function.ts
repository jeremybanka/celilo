/**
 * @celilo/capabilities - defineCapabilityFunction helper
 *
 * Ergonomic entry point for capability PROVIDERS — modules that implement
 * a capability function for other modules to consume (e.g. authentik's
 * `idp-functions.ts` provides `IdpCapability`). The parallel helper to
 * `defineHook`, which is for capability CONSUMERS.
 *
 * The helper's return type is inferred from `CapabilityRegistry[CapName]`,
 * so the compiler enforces that the factory returns an object matching the
 * capability's declared interface. Missing a method or typing one wrong
 * is a TypeScript error at the point of `defineCapabilityFunction`, not a
 * runtime surprise.
 *
 * Usage (authentik's `idp-functions.ts` after migration):
 *
 * ```typescript
 * import { defineCapabilityFunction } from '@celilo/capabilities';
 * import type { AuthentikConfig } from '../celilo/types'; // generated
 *
 * interface AuthentikSecrets {
 *   authentik_bootstrap_token: string;
 * }
 *
 * export default defineCapabilityFunction({
 *   capability: 'idp' as const,
 *   handler: ({ config, secrets, logger }) => {
 *     const apiUrl = `http://${config.target_ip}:9000`;
 *     const token = secrets.authentik_bootstrap_token;
 *
 *     return {
 *       async create_oidc_client(request) {
 *         // request is typed as CreateOidcClientRequest
 *         // return type must match CreateOidcClientResult
 *         // ...
 *       },
 *       async revoke_oidc_client(request) { // ... },
 *       async create_user(request) { // ... },
 *     };
 *   },
 * });
 * ```
 */

import type { CapabilityRegistry } from './capability-registry';
import { wrapWithLogging } from './logging';
import type { DeployedSystem, HookLogger } from './types';

/**
 * Brand symbol attached to every `defineCapabilityFunction` output so the
 * capability-loader can distinguish new-style factories from the legacy
 * plain-factory pattern. Exported under a well-known symbol name so the
 * loader can detect it without importing this package directly.
 */
export const CELILO_CAPABILITY_FACTORY_BRAND = Symbol.for('celilo.capability-factory');

/**
 * The context a capability factory receives. Config and secrets are
 * generic so provider modules can parameterize on their own generated
 * types. Logger is injected so the factory can log progress; Phase 6
 * wires auto-logging through this logger.
 */
export interface CapabilityFactoryContext<
  Config extends Record<string, unknown> = Record<string, unknown>,
  Secrets extends Record<string, string> = Record<string, string>,
> {
  config: Config;
  secrets: Secrets;
  /**
   * The provider module's deployed systems (openspec/specs/module-systems-addressing/spec.md).
   * Always an array — a capability function that needs its own host's address
   * (e.g. a DNS server's IP) reads `systems[0].ipv4_address` rather than the
   * removed `config.target_ip`.
   */
  systems: DeployedSystem[];
  logger: HookLogger;
  /**
   * The module CALLING this capability — not the one providing it.
   *
   * A provider that keeps per-consumer state needs to know whose state it is:
   * to scope a withdrawal to the caller, and to clean up when that caller is
   * removed. Without it a provider can only offer all-or-nothing operations,
   * and `unregisterRoutes()`-style methods cannot exist at all.
   *
   * `createPublicWeb` has always received this as `moduleId`; compiled
   * factories did not, so a module-provided capability was structurally unable
   * to do what the framework-provided one does. This closes that gap generically
   * rather than per capability.
   *
   * Empty string when the provider is running its OWN hook rather than serving
   * a consumer — there is no caller in that case, and inventing one would make
   * the provider look like its own consumer.
   */
  consumerModuleId: string;
}

/**
 * The definition passed to `defineCapabilityFunction`:
 * - `capability`: the capability name from CapabilityRegistry. Declared as
 *   a literal via `as const` so the compiler picks the exact interface.
 * - `handler`: the factory that builds the method table. Its return type
 *   must match `CapabilityRegistry[CapName]` or TypeScript will error.
 */
export interface CapabilityFunctionDefinition<
  CapName extends keyof CapabilityRegistry,
  Config extends Record<string, unknown>,
  Secrets extends Record<string, string>,
> {
  capability: CapName;
  handler: (ctx: CapabilityFactoryContext<Config, Secrets>) => CapabilityRegistry[CapName];
}

/**
 * The compiled factory shape that the capability-loader invokes: takes a
 * context object, returns the interface the capability promises.
 */
export type CompiledCapabilityFactory<
  CapName extends keyof CapabilityRegistry,
  Config extends Record<string, unknown>,
  Secrets extends Record<string, string>,
> = ((ctx: CapabilityFactoryContext<Config, Secrets>) => CapabilityRegistry[CapName]) & {
  readonly [CELILO_CAPABILITY_FACTORY_BRAND]: true;
  /** The capability name this factory implements. */
  readonly capability: CapName;
};

/**
 * Wrap a capability factory with the Celilo factory brand.
 *
 * Return-type inference is the headline feature here: if the handler
 * returns an object missing any method declared on
 * `CapabilityRegistry[CapName]`, or with a mismatched signature, it's a
 * TypeScript error at the `defineCapabilityFunction` call site.
 *
 * HOOK_API_V2 Phase 6 (D6): the runtime body now wraps the handler's
 * returned method table with `wrapWithLogging`, using the logger
 * supplied via the factory context. Every method call from a consumer
 * automatically produces `→ <cap>.<method>` / `✓` / `✗` log lines —
 * no per-call boilerplate inside the factory.
 */
export function defineCapabilityFunction<
  CapName extends keyof CapabilityRegistry,
  Config extends Record<string, unknown> = Record<string, unknown>,
  Secrets extends Record<string, string> = Record<string, string>,
>(
  def: CapabilityFunctionDefinition<CapName, Config, Secrets>,
): CompiledCapabilityFactory<CapName, Config, Secrets> {
  const compiled = ((ctx: CapabilityFactoryContext<Config, Secrets>) => {
    const methods = def.handler(ctx);
    return wrapWithLogging(methods, ctx.logger, def.capability);
  }) as CompiledCapabilityFactory<CapName, Config, Secrets>;

  Object.defineProperty(compiled, CELILO_CAPABILITY_FACTORY_BRAND, {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(compiled, 'capability', {
    value: def.capability,
    enumerable: true,
    writable: false,
    configurable: false,
  });

  return compiled;
}

/**
 * Runtime helper: is the given value a Celilo capability factory
 * produced by `defineCapabilityFunction`? Used by the capability-loader
 * to distinguish new-style factories from the legacy plain-function
 * pattern.
 */
export function isCompiledCapabilityFactory(
  fn: unknown,
): fn is CompiledCapabilityFactory<
  keyof CapabilityRegistry,
  Record<string, unknown>,
  Record<string, string>
> {
  return typeof fn === 'function' && Reflect.get(fn, CELILO_CAPABILITY_FACTORY_BRAND) === true;
}
