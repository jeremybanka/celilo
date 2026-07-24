/**
 * @celilo/capabilities - defineHook helper
 *
 * Ergonomic entry point for module hook scripts. Wraps a raw
 * `async function(context: HookContext)` with typed config, typed
 * capabilities (non-null for required, optional for optional), and a
 * brand symbol that Phase 8 of HOOK_API_V2 uses to distinguish new-style
 * hooks from the legacy raw-function pattern.
 *
 * Usage:
 *
 * ```typescript
 * import { defineHook } from '@celilo/capabilities';
 * import type { LunacycleConfig } from './celilo/types'; // generated
 *
 * export default defineHook<LunacycleConfig, ['public_web', 'idp']>({
 *   requires: ['public_web', 'idp'] as const,
 *   handler: async ({ config, capabilities, logger }) => {
 *     // config: LunacycleConfig
 *     // capabilities.public_web: PublicWebCapability  (guaranteed)
 *     // capabilities.idp: IdpCapability                (guaranteed)
 *     await capabilities.public_web.register_route({ ... });
 *   },
 * });
 * ```
 */

import type {
  CapabilityRegistry,
  ResolveCapabilities,
  ResolvePartialCapabilities,
} from './capability-registry';
import type { HookOutput } from './contracts';
import type { DeployedSystem, HookContext, HookLogger, HookName } from './types';

/**
 * Brand symbol attached to every `defineHook` output so the executor
 * (Phase 8) can distinguish new-style hooks from legacy raw functions.
 * The symbol is exported under a well-known name so the executor can
 * detect it via `Reflect.get(fn, CELILO_HOOK_BRAND)` without importing
 * this package directly.
 */
export const CELILO_HOOK_BRAND = Symbol.for('celilo.hook');

/**
 * A capability name that is known to the registry. Used as the constraint
 * for `requires` and `optional` arrays.
 */
type CapName = keyof CapabilityRegistry;

/**
 * The strongly-typed context a `defineHook` handler receives.
 *
 * `Config` is the generated per-module config shape (see HOOK_API_V2 D2).
 * `Required` is the tuple of required capability names (non-null at runtime).
 * `Optional` is the tuple of optional capability names (may be undefined).
 *
 * The `capabilities` object is the intersection of required (total) and
 * optional (partial) capability maps, matching the runtime guarantee the
 * executor provides (D3).
 */
export interface TypedHookContext<
  Config extends Record<string, unknown>,
  Required extends readonly CapName[],
  Optional extends readonly CapName[] = [],
> {
  /** Module config, typed from the generated per-module Config interface. */
  config: Config;
  /** Module secrets (decrypted). Still `Record<string, string>` for now. */
  secrets: Record<string, string>;
  /**
   * The 0..N systems this module has deployed onto
   * (openspec/specs/module-systems-addressing/spec.md). Always an array — there is deliberately
   * no singular convenience, so the 0/1/N reality stays visible at every call
   * site. Replaces the old framework-injected `config.target_ip`.
   */
  systems: DeployedSystem[];
  /** Required + optional capabilities, non-null required, partial optional. */
  capabilities: ResolveCapabilities<Required> & ResolvePartialCapabilities<Optional>;
  /** Logger for reporting progress. */
  logger: HookLogger;
  /** Debug mode flag (e.g. Playwright headless: false). */
  debug: boolean;
  /** Directory for saving screenshots on failure. */
  screenshotDir: string;
  /**
   * Dynamic inputs passed via `HookContext[key]` — e.g. `backup_dir`,
   * `artifact_path`, `restore_dir` for backup/restore hooks. These are
   * typed per-hook by the contract version (see HOOK_API_V2 D7, Phase 7).
   * Until Phase 7 lands, they're untyped.
   */
  [key: string]: unknown;
}

/**
 * The definition passed to `defineHook`. Authors provide:
 * - `hook` (optional): the lifecycle hook name. When provided, the
 *   handler's required return type is inferred from the v1 contract via
 *   `HookOutput<Hook>`. When omitted, the return type defaults to `void`
 *   (the legacy behavior — backwards-compatible).
 * - `requires`: capability names their hook depends on (runtime-guaranteed)
 * - `optional` (optional): capability names that may or may not be present
 * - `handler`: the actual async function that runs
 *
 * The generic parameters let TypeScript infer the types of `config` and
 * `capabilities` inside the handler.
 *
 * Phase 7 / D7: the `Hook` generic uses a `const` type parameter so authors
 * can write `hook: 'on_backup'` without `as const` and TypeScript still
 * narrows it to the literal type — see `defineHook` below.
 */
export interface HookDefinition<
  Config extends Record<string, unknown>,
  Required extends readonly CapName[],
  Optional extends readonly CapName[] = [],
  Hook extends HookName | undefined = undefined,
> {
  /**
   * The lifecycle hook this script implements. Optional for backwards
   * compatibility — pre-Phase-7 callers omit it and get `Promise<void>`
   * as the handler return type. Provide it to opt into typed return
   * values from the contract registry.
   */
  hook?: Hook;
  requires: Required;
  optional?: Optional;
  handler: (
    ctx: TypedHookContext<Config, Required, Optional>,
  ) => Promise<HookOutput<Hook>>;
}

/**
 * The function shape the executor invokes: takes a raw `HookContext`,
 * returns the handler's output.
 */
export type CompiledHook<Output = void> = ((rawCtx: HookContext) => Promise<Output>) & {
  readonly [CELILO_HOOK_BRAND]: true;
  /**
   * Required capability names, preserved at runtime so the executor's
   * pre-flight check (HOOK_API_V2 D3, Phase 3) can assert presence before
   * invoking the handler.
   */
  readonly requires: readonly CapName[];
  /**
   * Optional capability names, preserved at runtime so the
   * capability-loader knows which partial interfaces to populate.
   */
  readonly optional: readonly CapName[];
};

/**
 * Wrap a handler with typed config, required capability assertion, and the
 * Celilo hook brand.
 *
 * Runtime behavior is minimal: the returned function casts `rawCtx` to
 * `TypedHookContext` and invokes the handler. The TYPE-level guarantees
 * come from the generic parameters at compile time. The executor's
 * Phase 3 pre-flight check (D3) enforces required capabilities at
 * runtime; the executor's `validateHookOutputs` enforces required
 * outputs at runtime. This wrapper just adds the brand and preserves
 * the requires/optional metadata.
 *
 * Phase 7 / D7: the `Hook` generic is a `const` type parameter so the
 * literal hook name flows through inference without needing `as const`
 * at the call site. Pass `hook: 'on_backup'` and TypeScript will
 * require the handler to return the contract's backup output shape.
 */
export function defineHook<
  Config extends Record<string, unknown> = Record<string, unknown>,
  Required extends readonly CapName[] = readonly CapName[],
  Optional extends readonly CapName[] = [],
  const Hook extends HookName | undefined = undefined,
>(
  def: HookDefinition<Config, Required, Optional, Hook>,
): CompiledHook<HookOutput<Hook>> {
  const requires = def.requires;
  const optional = def.optional ?? ([] as readonly CapName[] as Optional);

  const compiled = (async (rawCtx: HookContext) => {
    // Phase 3 will insert a pre-flight check here. For now, the cast is
    // the only runtime action — the type guarantees come from the
    // generic parameters at compile time.
    return def.handler(rawCtx as unknown as TypedHookContext<Config, Required, Optional>);
  }) as CompiledHook<HookOutput<Hook>>;

  // Attach metadata visible at runtime. Cast via `Object.defineProperty`
  // so the readonly fields on CompiledHook are honored.
  Object.defineProperty(compiled, CELILO_HOOK_BRAND, {
    value: true,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(compiled, 'requires', {
    value: requires,
    enumerable: true,
    writable: false,
    configurable: false,
  });
  Object.defineProperty(compiled, 'optional', {
    value: optional,
    enumerable: true,
    writable: false,
    configurable: false,
  });

  return compiled;
}

/**
 * Runtime helper: is the given function a Celilo hook produced by
 * `defineHook`? Used by the executor (Phase 8) to decide whether to apply
 * pre-flight checks and invoke via the compiled wrapper, or to fall back
 * to the legacy raw-function path (Phases 1–7) / reject (Phase 8+).
 */
export function isCompiledHook(fn: unknown): fn is CompiledHook<unknown> {
  return (
    typeof fn === 'function' &&
    Reflect.get(fn, CELILO_HOOK_BRAND) === true
  );
}
