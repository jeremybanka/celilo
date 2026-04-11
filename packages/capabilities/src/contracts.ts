/**
 * @conductor/capabilities - hook contract output types
 *
 * Type-level mirror of the v1 hook contract's outputs (HOOK_API_V2 D7).
 * The runtime source of truth is `apps/conductor/src/manifest/contracts/v1.ts`,
 * which the hook executor uses to validate `validateHookOutputs` at
 * runtime. This file expresses the same shapes at the TypeScript level so
 * `defineHook` can derive a strongly-typed return type from the hook name.
 *
 * The two MUST stay in sync. Adding a new required output field to a hook
 * means updating both:
 *   1. `V1_HOOKS[<hook>].outputs[<field>] = { required: true }` (runtime check)
 *   2. The corresponding entry here (compile-time check)
 *
 * Drift between the two is caught by the executor's runtime check rejecting
 * a return shape that the type system already approved. The two layers are
 * complementary: TypeScript catches authoring mistakes, the runtime catches
 * any case where a non-typechecked module slips through.
 *
 * Adding a new optional output field is a v1.x additive change. Removing or
 * changing the type of a required output is a breaking change requiring v2.0.
 */

import type { HookName } from './types';

/**
 * Output shape for `on_backup` and `on_backup_analyze`. Both hooks return
 * the same metadata about the backup artifact set.
 *
 * - `artifact_count`: how many files the backup produced (or analyzed).
 * - `size_bytes`: total uncompressed size of the artifact set.
 * - `schema_version`: semver-ish identifier of the data schema, so a
 *   future restore can refuse to load an incompatible backup.
 */
export interface BackupHookOutput {
  artifact_count: number;
  size_bytes: number;
  schema_version: string;
}

/**
 * Output shape for `on_restore`. The restored item count is reported back
 * so the framework can show the user how much data was reinstated.
 */
export interface RestoreHookOutput {
  restored_items: number;
}

/**
 * Map of hook name → required output type, mirroring `V1_HOOKS` outputs in
 * `apps/conductor/src/manifest/contracts/v1.ts`. Hooks with no required
 * outputs return `void`.
 *
 * `defineHook` looks up the handler's expected return type via this map
 * when the author provides a `hook` field in the definition.
 */
export interface ContractV1HookOutputs {
  container_created: void;
  on_install: void;
  on_uninstall: void;
  health_check: void;
  validate_config: void;
  on_backup: BackupHookOutput;
  on_backup_analyze: BackupHookOutput;
  on_restore: RestoreHookOutput;
}

/**
 * Helper that resolves a hook name to its required output type. Used by
 * `defineHook`'s generic plumbing — see `define-hook.ts`.
 *
 * If `H` is `undefined` (the author didn't specify a hook name), the
 * resolved output is `void`. This is the backwards-compatible default for
 * Phase 1 / 3 / 5 / 6 callers that don't yet use the typed-output path.
 *
 * If `H` is a known hook name, the resolved output is the contract entry.
 */
export type HookOutput<H extends HookName | undefined> = H extends keyof ContractV1HookOutputs
  ? ContractV1HookOutputs[H]
  : void;
