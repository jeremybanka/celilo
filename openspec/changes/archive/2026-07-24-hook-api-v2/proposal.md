## Why

Module hook scripts are the main way authors interact with Celilo at runtime, but
the API boundary is minimally typed: `HookContext.config`, `.secrets`, and
`.capabilities` are all `Record<string, unknown>`, and hooks return
`Record<string, unknown>`. Every module re-declares the same capability interface
types, null-checks capabilities it already declared as required, casts config
values it already declared as required, and hand-writes step-by-step progress
logs. This change gives hook authors typed config, typed non-null required
capabilities, typed return values, framework auto-logging, higher-level capability
operations, and helpers (`defineHook` / `defineCapabilityFunction`) that make the
raw `async function(context)` pattern obsolete.

This change depends on and extends the manifest-v2 change: `optional.capabilities`
placement, the `celilo_contract` version registry, and codegen from
`variables.owns` are shared surfaces. Where they overlap, manifest-v2 owns the
manifest shape and this change owns the hook-authoring API on top of it.

## What Changes

- `@celilo/capabilities` exports composed interface types (`PublicWebCapability`,
  `IdpCapability`, `DnsRegistrarCapability`, `FirewallCapability`) and a
  `CapabilityRegistry` mapping capability names to those types.
- Add a `defineHook` helper: declaring `requires: ['public_web', 'idp'] as const`
  yields a `TypedHookContext` where those capabilities are non-null and typed.
- Add `optional.capabilities` (typed `Partial`, null-checked by the author) as a
  concept distinct from `requires.capabilities`.
- The executor enforces required-capability presence before running a hook and
  fails fast with an actionable message when a provider is missing.
- Generate a per-module `celilo/types.d.ts` `Config` interface from
  `variables.owns` via `celilo module types generate|check`, auto-regenerated on
  `module import`, drift-checked in CI. Required variables become non-optional
  fields; the executor asserts their presence at invocation time.
- Add higher-level composed capability operations (`publishStaticSite`,
  `registerReverseProxy`) alongside the retained primitives.
- Remove `moduleId` and `slug` from the public capability request API (framework
  injects them).
- Auto-log capability calls (`→` / `✓` / `✗`, method names only, no payloads) via
  a decorator applied at factory construction; factories take `logger` explicitly.
- Derive hook return types from the `celilo_contract` + hook-name output signature.
- Add `defineCapabilityFunction` for capability providers, enforcing the returned
  method table matches the registry interface and applying auto-logging.
- Remove the raw `async function(context)` hook pattern once all modules migrate.

## Capabilities

### New Capabilities

- `hook-authoring-api`: the typed `defineHook` / `defineCapabilityFunction` surface,
  required/optional capability typing and enforcement, config codegen, higher-level
  capability operations, and framework auto-logging.

### Modified Capabilities

<!-- none: the well-known capability *contracts* and data model are unchanged; this
     change is about the authoring API on top of them. Manifest-shape changes
     (optional.capabilities, celilo_contract) are owned by the manifest-v2 change. -->

## Impact

- `packages/capabilities/src/` — new interface types, `capability-registry.ts`,
  `define-hook.ts`, `define-capability-function.ts`, `logging.ts`, `contracts.ts`;
  `public-web.ts` gains high-level ops and drops `moduleId`/`slug`.
- `apps/celilo/src/hooks/executor.ts` — pre-flight required-capability check;
  eventually requires the `defineHook` brand on default exports.
- `apps/celilo/src/hooks/capability-loader.ts` — inject `moduleId`/`logger` into
  factories; populate required + optional capabilities.
- New codegen: `celilo module types generate|check`; auto-regen on `module import`.
- Every module hook script + capability provider (`modules/*/scripts/`,
  `modules/*/celilo/scripts/`) migrates to `defineHook` / `defineCapabilityFunction`.
- Overlaps manifest-v2 on `optional.capabilities`, `celilo_contract`, and
  `variables.owns`-driven codegen.
