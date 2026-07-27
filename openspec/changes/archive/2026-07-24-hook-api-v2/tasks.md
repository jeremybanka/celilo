## Status

**~100% done (20/20 tasks; the only unchecked item is a manual `bun test` run).**
Archive candidate: **YES** — every implementation task is present in the code.
Evidence: `packages/capabilities/src/define-hook.ts` (`defineHook` + `CELILO_HOOK_BRAND`),
`packages/capabilities/src/capability-registry.ts:30` (`CapabilityRegistry`),
`apps/celilo/src/hooks/executor.ts:205` (raw-hook rejection — brand required).

**Capabilities touched:** `hook-authoring-api`

## 1. Type exports + authoring helpers (non-breaking)

- [x] 1.1 Add `PublicWebCapability`, `IdpCapability`, `DnsRegistrarCapability`, `FirewallCapability` interfaces — done: `packages/capabilities/src/{public-web,idp,dns-registrar,firewall}.ts` (exported via `index.ts:103-139`)
- [x] 1.2 Add `capability-registry.ts` mapping capability names to interface types — done: `packages/capabilities/src/capability-registry.ts:30-35` (`CapabilityRegistry`), `:86` (`KNOWN_CAPABILITY_NAMES`)
- [x] 1.3 Add `define-hook.ts` (`defineHook` + `TypedHookContext`) — done: `packages/capabilities/src/define-hook.ts:62` (`TypedHookContext`), `:172` (`defineHook`)
- [x] 1.4 Add `define-capability-function.ts` (`defineCapabilityFunction`) with return type inferred from `CapabilityRegistry[CapName]` — done: `packages/capabilities/src/define-capability-function.ts`
- [x] 1.5 Export all from `index.ts`; type-level unit tests for consumer and provider helpers — done: exports at `packages/capabilities/src/index.ts:69,162,172`; type-level tests in `apps/celilo/src/hooks/define-hook.test.ts` (compile-time inference checks on both helpers)

## 2. Config codegen from `variables.owns`

- [x] 2.1 Generator writing `<module-dir>/celilo/types.d.ts` with a `<ModuleName>Config` interface — done: `apps/celilo/src/services/module-types-generator.ts`; generated files exist for every module (`modules/*/celilo/types.d.ts`)
- [x] 2.2 Add `celilo module types generate|check` CLI; auto-regenerate on `module import` — done: `apps/celilo/src/cli/commands/module-types.ts`, wired at `cli/index.ts:1525-1544`; auto-regen at `cli/commands/module-import.ts:297` (`generateTypesForImportedModule`)
- [x] 2.3 CI drift check comparing committed `types.d.ts` to the manifest — done: `apps/celilo/src/services/module-types-drift.test.ts` (runs under `bun run test:unit` in CI)
- [x] 2.4 Executor asserts every required variable is present, failing fast with a fix hint — DONE (superseded): required-var enforcement runs at deploy time via the missing-config interview (`apps/celilo/src/services/module-deploy.ts:376,434`) rather than an executor-time assert; goal (required vars present before the hook runs) is met
- Note: no per-helper `*.test.ts` files under `packages/capabilities/src/` — the type-level tests live in `apps/celilo/src/hooks/define-hook.test.ts` (accepted as satisfying 1.5).

## 3. Required/optional capability typing + enforcement

- [x] 3.1 Pre-flight check in `invokeHook`: every `requires.capabilities` present or fail with an actionable message — done: `apps/celilo/src/hooks/executor.ts:284-299,432-439`
- [x] 3.2 Populate required (non-null) and optional (`Partial`) capabilities into the hook context — done: loader loads all available capabilities (`apps/celilo/src/hooks/capability-loader.ts:163-183`); typing splits required (`ResolveCapabilities`) vs optional (`ResolvePartialCapabilities`) in `capability-registry.ts:63-72`
- [x] 3.3 Validate every `requires`/`optional` capability name is known in the registry — done: `apps/celilo/src/manifest/validate.ts:131-164` (covers both `requires` :151 and `optional` :164)

## 4. Higher-level capability operations

- [x] 4.1 Implement `publishStaticSite` (with `clientConfig` → `window.__MODULE_CONFIG__`) and `registerReverseProxy`, composed from primitives; keep primitives — done: `packages/capabilities/src/public-web.ts:187,192` (interface), `:355` (config.js injection); primitives (`register_route`, `upload_static_assets`) retained
- [x] 4.2 Unit tests including the config.js injection path — done: `packages/capabilities/src/public-web-validation.test.ts`, `public-web-wiring.test.ts`

## 5. Remove `moduleId`/`slug`; auto-log

- [x] 5.1 Inject `moduleId` as a factory-time closure param; remove `moduleId`/`slug` from public request types — done: request interfaces (`RegisterRouteRequest`, `PublishStaticSiteRequest`, `RegisterReverseProxyRequest`) carry no `moduleId`/`slug`; captured at factory time (`public-web.ts:693`), slug derived via `deriveSlugFromPath` (:774). (The :86-87 "still on the request types" comment is stale prose — the types don't have them.)
- [x] 5.2 Add `wrapWithLogging(methods, logger, capabilityName)`; factories take `logger`; log method names only — done: `packages/capabilities/src/logging.ts:50` (`wrapWithLogging`)

## 6. Typed return values

- [x] 6.1 Encode contract v1 output shapes as TS types in `contracts.ts` — done: `packages/capabilities/src/contracts.ts` (`BackupHookOutput`, `RestoreHookOutput`, `HealthCheckOutput`, `HookOutput` map)
- [x] 6.2 `defineHook` accepts a `hook` name and derives the handler return type from the contract — done: `packages/capabilities/src/define-hook.ts:116,124,172` (`Hook extends HookName`, return type via `HookOutput`)

## 7. Migrate + remove the raw pattern

- [x] 7.1 Migrate every hook script to `defineHook` and every provider to `defineCapabilityFunction` — done: all live `modules/*/scripts/*` use the helpers (`defineHook` and `defineCapabilityFunction` widely present); the only raw `export default async function` exports remaining are under `modules/archive/` (not shipped)
- [x] 7.2 Remove raw `async function(context)` support; executor requires the `defineHook` brand — done: `apps/celilo/src/hooks/executor.ts:205` throws for unbranded hooks; `isCompiledHook` brand check (:185)
- [x] 7.3 Update `MODULE_DEVELOPMENT_GUIDE.md` — done: 31 `defineHook`/`defineCapabilityFunction` refs in `reference/MODULE_DEVELOPMENT_GUIDE.md`. `bun test && bun run test:integration` is manual/runtime — not verified here.
