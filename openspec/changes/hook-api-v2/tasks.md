## 1. Type exports + authoring helpers (non-breaking)

- [ ] 1.1 Add `PublicWebCapability`, `IdpCapability`, `DnsRegistrarCapability`, `FirewallCapability` interfaces alongside their factories
- [ ] 1.2 Add `capability-registry.ts` mapping capability names to interface types
- [ ] 1.3 Add `define-hook.ts` (`defineHook` + `TypedHookContext`) as a thin runtime wrapper
- [ ] 1.4 Add `define-capability-function.ts` (`defineCapabilityFunction`) with return type inferred from `CapabilityRegistry[CapName]`
- [ ] 1.5 Export all from `packages/capabilities/src/index.ts`; add type-level unit tests for consumer and provider helpers

## 2. Config codegen from `variables.owns`

- [ ] 2.1 Add generator writing `<module-dir>/celilo/types.d.ts` with a `<ModuleName>Config` interface (required→non-optional, optional-no-default→optional, optional-with-default→non-optional; array→`unknown[]`, object→`Record<string, unknown>`)
- [ ] 2.2 Add `celilo module types generate|check` CLI commands; auto-regenerate on `module import`
- [ ] 2.3 Add CI drift check comparing committed `types.d.ts` to the manifest
- [ ] 2.4 Executor asserts every required variable is present at invocation time, failing fast with a fix hint

## 3. Required/optional capability typing + enforcement

- [ ] 3.1 Pre-flight check in `invokeHook`: every `requires.capabilities` present or fail with an actionable message
- [ ] 3.2 Populate required (non-null) and optional (`Partial`) capabilities into the hook context
- [ ] 3.3 Validate that every `requires`/`optional` capability name is known in the registry

## 4. Higher-level capability operations

- [ ] 4.1 Implement `publishStaticSite` (with opinionated `clientConfig` → `window.__MODULE_CONFIG__` injection) and `registerReverseProxy`, composed from primitives; keep primitives
- [ ] 4.2 Unit tests including the config.js injection path

## 5. Remove `moduleId`/`slug`; auto-log

- [ ] 5.1 Inject `moduleId` as a factory-time closure param; remove `moduleId`/`slug` from public request types (DB still keys by module ID)
- [ ] 5.2 Add `wrapWithLogging(methods, logger, capabilityName)`; factories take `logger` explicitly; log method names only (`→`/`✓`/`✗`), never payloads

## 6. Typed return values

- [ ] 6.1 Encode contract v1 output shapes as TS types in `contracts.ts`
- [ ] 6.2 `defineHook` accepts a `hook` name and derives the handler return type from the contract

## 7. Migrate + remove the raw pattern

- [ ] 7.1 Migrate every hook script to `defineHook` and every capability provider to `defineCapabilityFunction`
- [ ] 7.2 Remove raw `async function(context)` support; executor requires the `defineHook` brand on the default export
- [ ] 7.3 Update `MODULE_DEVELOPMENT_GUIDE.md`; `bun test && bun run test:integration`
