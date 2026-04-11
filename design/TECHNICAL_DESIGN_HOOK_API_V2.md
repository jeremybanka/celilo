# Technical Design: Hook API v2

**Status:** Draft — awaiting review
**Author:** Discussion between @psbanka and Claude, 2026-04-10
**Related:**
- [MODULE_DEVELOPMENT_GUIDE.md](./MODULE_DEVELOPMENT_GUIDE.md)
- [TECHNICAL_DESIGN_MANIFEST_V2.md](./TECHNICAL_DESIGN_MANIFEST_V2.md)
- [TECHNICAL_DESIGN_MODULE_LIFECYCLE.md](./TECHNICAL_DESIGN_MODULE_LIFECYCLE.md)

---

## Context

The hook scripts that modules write (files like `modules/lunacycle/conductor/scripts/setup-web.ts`) are the main way module authors interact with Conductor at runtime. Hooks receive a `HookContext` containing config, secrets, capabilities, and a logger, and return data that the executor validates against the module's declared contract version.

The current API boundary is **minimally typed**. Everything flows through `Record<string, unknown>`:

- `HookContext.config: Record<string, unknown>`
- `HookContext.secrets: Record<string, string>`
- `HookContext.capabilities: Record<string, unknown>`
- Hook return type: `Record<string, unknown>`

This has a cost: every module re-declares the same interface types, does the same null-checks for capabilities that it already declared as required, writes the same step-by-step progress logs around capability calls, and carries the same assertion-style defensive code (`String(config.foo || '')`, `capabilities?.idp as IdpCapability | undefined`) that the framework could handle once.

The immediate trigger for this design is a review of `modules/lunacycle/conductor/scripts/setup-web.ts` where the author (@psbanka) flagged six categories of friction inline. They're enumerated below.

## User's pain points (from the lunacycle review)

These are the raw comments from the code review that motivated this design. Each one becomes a decision below.

1. **Capability interface types are redefined per-consumer.** The `IdpCapability` and `PublicWebCapability` interfaces are redeclared inside `setup-web.ts` because `@conductor/capabilities` doesn't export them. Every consumer repeats the same declarations.

2. **Hook return type is `Record<string, unknown>`.** There's no guidance on what a hook should return, whether anything consumes it, or what shape matches the contract.

3. **`capabilities?.idp as IdpCapability | undefined` defensive cast.** The module's manifest declares `idp` as a required capability, but the hook still has to null-check it and cast it manually. The framework should guarantee presence when the manifest declares the requirement.

4. **Step-by-step progress logging is boilerplate.** `logger.info('Registering static asset route at /lunacycle...')` before each capability call is the kind of thing the framework should do automatically, based on the call being made.

5. **Two-step "register + upload" pattern for static sites.** Publishing a static site requires calling `register_route` *and* `upload_static_assets` separately, writing a `config.js` file by hand in between, then navigating a path like `dist/apps/lunacycle-web`. A lot of work for a common pattern.

6. **Opaque parameters: `moduleId` and `slug`.** Both parameters on `register_route` are redundant — `moduleId` is already known to the framework (it's how the hook script was found), and `slug` is always equal to the module ID in practice. These leak internal implementation details into every call site.

7. **Config values are typed `any`.** Every read of `config.primary_domain`, `config.idp_application`, `config.build_artifacts_dir` gets no type help and no guarantee that the value exists. Modules end up writing `String(config.primary_domain || '')` even though the manifest declares `primary_domain` as `required: true`. If it's truly required, the framework should either guarantee it's present or refuse to invoke the hook.

## Current state (grounded in code)

This survey is from 2026-04-10. File paths and line numbers are accurate for that commit.

**`@conductor/capabilities` package** (`packages/capabilities/src/`):
- Exports factory functions (`createPublicWeb` at `public-web.ts`) and request/response types (`RegisterRouteRequest`, `UploadStaticAssetsRequest`, etc.).
- Does **not** export composed interface types like `PublicWebCapability` or `IdpCapability`. That's why the lunacycle script has to redefine them.
- Exports `HookContext`, `HookLogger`, `HookResult`, `HookDefinition`, `HookName` types.

**`HookContext` type** (`apps/conductor/src/hooks/types.ts:38-53` and re-exported from `packages/capabilities/src/types.ts`):
```typescript
export interface HookContext {
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  logger: HookLogger;
  debug: boolean;
  screenshotDir: string;
  capabilities: Record<string, unknown>;
  [key: string]: unknown;
}
```
Three of the four most-used fields are `Record<string, unknown>`.

**Capability function patterns**:
- `public-web.ts` exports a factory `createPublicWeb({ config, secrets, routeOps })` that returns an object with `register_route`, `upload_static_assets`, `unregister_routes` methods. No higher-level composed operations exist.
- `idp-functions.ts` in `modules/authentik/scripts/` exports `createIdp({ config, secrets })` returning `create_oidc_client`, `revoke_oidc_client`, `create_user`, etc.
- Both are registered in `apps/conductor/src/hooks/capability-loader.ts:CAPABILITY_MODULE_MAP`.
- `register_route` takes `{ slug, type, path, moduleId, targetHost?, targetPort?, subdomain?, websocket? }` and returns `{ success, caddyPath? }`. The `slug` is used as the directory name under `/srv/www/` for static content and as the key in the `webRoutes` DB table.
- `upload_static_assets` takes `{ slug, sourceDir }` and returns `{ success, filesUploaded, contentHash }`. It tars the source directory to the Caddy box via SSH and stores the content hash in the DB.

**Config population** (`apps/conductor/src/variables/context.ts:222-289`):
- `buildResolutionContext()` queries the `moduleConfigs` database table to build `selfConfig` as `Record<string, string>` (plus complex types via JSON columns).
- The manifest's `variables.owns` is used to *validate* and *default* values but the resulting `config` object is still untyped.
- Conductor has all the type information it needs to give hooks a strongly-typed config. It just doesn't currently propagate it.

**Hook return value usage** (`apps/conductor/src/services/module-deploy.ts:619-657`):
- After `invokeHook` returns, if the hook is `container_created` on a capability provider, the string-valued outputs are encrypted and stored as secrets on the provider module keyed by output name.
- Other hooks' return values are validated against the contract (`validateHookOutputs` checks required fields from `contracts/v1.ts`) and then mostly ignored. The `on_install` hook, which is what lunacycle's `setup-web.ts` is, has zero required outputs in contract v1.0, so the return value is effectively unused.

**Hook definition pattern** (every module):
```typescript
export default async function setupWeb(context: HookContext): Promise<Record<string, unknown>> { ... }
```
No `defineHook` helper, no generic type parameters, no type-safe way to declare required capabilities. All discovery happens via the default export and the manifest's `hooks.<name>.script` field.

---

## Design Decisions

### D1. Export capability interface types + `defineHook` helper

**Problem:** Every module that consumes a capability redefines its interface.

**Solution:** `@conductor/capabilities` exports composed interface types for every well-known capability, and a `defineHook` helper that ties the manifest's `requires.capabilities` to the type of `HookContext.capabilities`.

```typescript
// packages/capabilities/src/public-web.ts
export interface PublicWebCapability {
  register_route(req: RegisterRouteRequest): Promise<RegisterRouteResult>;
  upload_static_assets(req: UploadStaticAssetsRequest): Promise<UploadStaticAssetsResult>;
  unregister_routes(req: { slug: string }): Promise<void>;
  publishStaticSite(req: PublishStaticSiteRequest): Promise<PublishStaticSiteResult>;
  registerReverseProxy(req: RegisterReverseProxyRequest): Promise<RegisterReverseProxyResult>;
}

// packages/capabilities/src/idp.ts  (new file)
export interface IdpCapability {
  create_oidc_client(req: CreateOidcClientRequest): Promise<CreateOidcClientResult>;
  revoke_oidc_client(req: { client_id: string }): Promise<void>;
  create_user(req: CreateUserRequest): Promise<CreateUserResult>;
}

// Similar for DnsRegistrarCapability, FirewallCapability, etc.
```

The `defineHook` helper uses a **string-to-type lookup** so declaring `requires: ['public_web', 'idp']` gives you a context where `capabilities.public_web` and `capabilities.idp` are fully typed:

```typescript
// packages/capabilities/src/define-hook.ts
export interface CapabilityRegistry {
  public_web: PublicWebCapability;
  idp: IdpCapability;
  dns_registrar: DnsRegistrarCapability;
  firewall: FirewallCapability;
}

type ResolveCapabilities<T extends readonly (keyof CapabilityRegistry)[]> = {
  [K in T[number]]: CapabilityRegistry[K];
};

export function defineHook<
  Caps extends readonly (keyof CapabilityRegistry)[],
  Config extends Record<string, unknown>,
  Output = void,
>(def: {
  requires: Caps;
  optional?: readonly (keyof CapabilityRegistry)[];
  handler: (ctx: TypedHookContext<Config, Caps>) => Promise<Output>;
}): (rawCtx: HookContext) => Promise<Output>;
```

**Usage in lunacycle** (after migration):
```typescript
import { defineHook } from '@conductor/capabilities';
import type { LunacycleConfig } from './types'; // generated, see D2

export default defineHook({
  requires: ['public_web', 'idp'] as const,
  handler: async ({ config, capabilities, logger }) => {
    // capabilities.public_web: PublicWebCapability  (non-null, typed)
    // capabilities.idp: IdpCapability              (non-null, typed)
    // config: LunacycleConfig                       (typed per D2)
  },
});
```

The `as const` on `requires` preserves literal types through the generic inference. This is idiomatic for lookup-based generic helpers and matches patterns in libraries like Zod, tRPC, and Effect.

### D2. Typed `config` via codegen from `variables.owns`

**Problem:** `config.primary_domain`, `config.build_artifacts_dir`, etc. are all `any`. Modules read them with `String(x || '')` defensive patterns.

**Solution:** Generate a TypeScript `Config` type per module from its `manifest.yml variables.owns` array. The generated file lives in the module directory and is committed alongside the manifest.

**Why codegen:** this project already uses codegen in two places. `drizzle-kit generate` produces SQL migrations from the TypeScript schema in `src/db/schema.ts` — authors run `bun run db:generate` during development and commit the output. MANIFEST_V2's `bun run export:schema` (shipped 2026-04) generates `schemas/module-manifest.schema.json` from the Zod `ModuleManifestSchema` and has a CI drift check. Generating `<module>/conductor/types.d.ts` from `manifest.yml` is the same mental model applied to a new source. Authors edit YAML, types update automatically, drift is caught in CI. The generated file is a `.d.ts` (declaration file), not a `.ts` — editors present it as "type info from your build" rather than "code you wrote," which matches the idiom.

**Alternative considered and rejected:** inverting the source of truth so authors define their config schema in Zod/TypeScript and the YAML manifest is generated from it. This would give free type inference via `z.infer`. Rejected because it undoes MANIFEST_V2's IDE validation pipeline: the entire `# yaml-language-server: $schema=...` story assumes humans edit the YAML directly with autocomplete and red underlines. If the YAML becomes generated output, the JSON Schema becomes documentation-only and external modules like lunacycle would have to depend on Conductor's TypeScript packages just to author a manifest.

**CLI commands:**

- **`conductor module types generate <path>`** — primary developer UX. Reads `<path>/manifest.yml`, writes `<path>/conductor/types.d.ts`. Authors run this during development, before writing or updating hook scripts. No side effects beyond writing the types file.
- **`conductor module import <path>`** — regenerates types automatically as a belt-and-suspenders measure, so the imported module's committed types can't drift from its manifest at import time. This is a safety net, not the primary UX.
- **`conductor module types check <path>`** — CI check. Regenerates the types in-memory, compares byte-for-byte to the committed `<path>/conductor/types.d.ts`, fails with a "run `conductor module types generate`" hint if they diverge. Same pattern as `bun run check:schema` for the MANIFEST_V2 JSON Schema.

**Generated file format:** `<module-dir>/conductor/types.d.ts`, committed alongside the manifest:

```typescript
// modules/lunacycle/conductor/types.d.ts  (generated — do not edit)
export interface LunacycleConfig {
  /** Container hostname */
  hostname: string;
  /** Port for the LunaCycle API server */
  app_port: number;
  /** Primary domain for the deployment (from dns_registrar capability) */
  primary_domain: string;
  /** IDP base URL for OIDC token verification */
  idp_base_url: string;
  /** IDP application slug used for the OIDC client name */
  idp_application: string;
  /** Container IP address (from infrastructure selection) */
  container_ip: string;
  /** Proxmox node (auto-derived from container service) */
  target_node: string;
  /** LXC template path */
  lxc_template: string;
}
```

**Required vs optional:**
- A variable with `required: true` becomes a non-optional field (`hostname: string`).
- A variable with `required: false` AND no `default` becomes optional (`hostname?: string`).
- A variable with `required: false` AND a `default` becomes non-optional (the default guarantees presence).

**Type mapping** (simple, matches Zod's inference):
- `type: string` → `string`
- `type: integer` or `type: number` → `number`
- `type: boolean` → `boolean`
- `type: array` → `unknown[]` (or a typed array if `items:` is declared, future enhancement)
- `type: object` → `Record<string, unknown>` (same note)

**Validation at invocation time:** Before running any hook, the executor asserts that every `required: true` variable (after defaults and derivation) is present in the config, and fails fast with "Required variable X is missing; set it via `conductor module config set ...`" if not. This turns the codegen type into a runtime guarantee.

**Ergonomics:**
- Authors run `conductor module types generate <path>` during development, before writing hook scripts. Then import normally with `conductor module import <path>`.
- The generated file is committed so the module works standalone. External modules like lunacycle can generate their types locally (by checking out Conductor or via a small helper script) and commit the result — they don't need Conductor running to author a manifest.
- The guide documents: "If you change `variables.owns` in your manifest, regenerate types with `conductor module types generate <path>`. CI enforces that the committed types match the manifest via `conductor module types check <path>`."

**Runtime-only typing was considered and rejected.** The alternative — `defineHook<LunacycleConfig, ['public_web', 'idp']>` with a hand-written `LunacycleConfig` — requires authors to keep the TypeScript type in sync with the YAML manifest manually. Strictly worse than codegen.

### D3. Non-null required capabilities; distinct optional capabilities

**Problem:** The `capabilities?.idp as IdpCapability | undefined` pattern, followed by `if (idp) { ... }`, is boilerplate for capabilities the manifest *requires*. If `idp` is required, it should be guaranteed non-null.

**Solution:** The executor enforces capability presence at invocation time.

**Split `requires` into two concepts:**

1. **`requires.capabilities`** — must be present or the hook refuses to run. Typed as non-null in `TypedHookContext`.
2. **`optional.capabilities`** — present if the providing module is installed, `undefined` otherwise. Typed as `Partial<...>`. Module code *does* need to null-check these.

In the manifest:
```yaml
conductor_contract: "1.0"
id: lunacycle
requires:
  capabilities:
    - name: public_web
      version: 2.0.0
    - name: idp
      version: 1.0.0
optional:
  capabilities:
    - name: monitoring
      version: 1.0.0
```

In the hook:
```typescript
export default defineHook({
  requires: ['public_web', 'idp'] as const,
  optional: ['monitoring'] as const,
  handler: async ({ capabilities }) => {
    // capabilities.public_web: PublicWebCapability   (guaranteed)
    // capabilities.idp: IdpCapability                 (guaranteed)
    // capabilities.monitoring?: MonitoringCapability  (maybe)

    capabilities.idp.create_oidc_client({ ... });           // no null check
    capabilities.monitoring?.recordEvent({ ... });          // null check required
  },
});
```

**Runtime enforcement:** `invokeHook` looks up each required capability in `context.capabilities` before running the handler. If any is missing, it fails with a clear error: `Hook 'on_install' requires capability 'idp' but no provider is installed. Install authentik (or any module providing idp@^1.0.0) first.`

**Validation rule addition (MANIFEST_V2 follow-up):** The `validate.ts` checks should verify that every `requires.capabilities[].name` AND `optional.capabilities[].name` is a known capability in the registry. Today this is partially enforced; making it airtight removes typos as a class of bug.

### D4. Higher-level capability operations

**Problem:** Publishing a static site is: call `register_route`, write a `config.js` file by hand, call `upload_static_assets`, all with overlapping parameters (`slug`, `moduleId`, `path`, `sourceDir`). The author is doing framework-level work.

**Solution:** Add higher-level composed operations to each capability, *without removing* the primitives.

**New operations on `PublicWebCapability`:**

```typescript
interface PublishStaticSiteRequest {
  /** The URL path where the site is served, e.g. "/lunacycle" */
  path: string;
  /** Absolute path on the Conductor host to the directory to upload */
  sourceDir: string;
  /**
   * Build-time config to inject into the site as window.__MODULE_CONFIG__.
   * If provided, the framework writes a config.js file into sourceDir before
   * uploading. The frontend can read it via:
   *
   *   declare global { interface Window { __MODULE_CONFIG__: ClientConfig } }
   *
   * If your site serves its config differently, omit this and write your
   * own file before calling, or fall back to the lower-level primitives.
   */
  clientConfig?: Record<string, string | number | boolean>;
}

interface PublishStaticSiteResult {
  path: string;
  filesUploaded: number;
  contentHash: string;
}

interface RegisterReverseProxyRequest {
  path: string;
  targetHost: string;
  targetPort: number;
  websocket?: boolean;
  subdomain?: string;
}
```

**Lunacycle's `setup-web.ts` after the redesign:**
```typescript
await capabilities.public_web.publishStaticSite({
  path: '/lunacycle',
  sourceDir: `${config.build_artifacts_dir}/dist/apps/lunacycle-web`,
  clientConfig: {
    AUTHENTIK_URL: `https://auth.${config.primary_domain}/application/o`,
    CLIENT_ID: 'lunacycle-web',
    APPLICATION_SLUG: config.idp_application,
    REDIRECT_URI: `https://www.${config.primary_domain}/lunacycle/auth/callback`,
  },
});

await capabilities.public_web.registerReverseProxy({
  path: '/lunacycle/api',
  targetHost: config.container_ip,
  targetPort: config.app_port,
  websocket: true,
});
```

Two calls instead of eight lines of setup for each route. The `clientConfig` injection is opinionated: it assumes the `window.__MODULE_CONFIG__` convention. A module that needs a different convention can still call the lower-level `upload_static_assets` directly. Progressive disclosure.

**Primitives stay:** `register_route` and `upload_static_assets` continue to exist for modules with unusual needs. The guide steers authors toward `publishStaticSite`/`registerReverseProxy` as the default path.

### D5. Remove `moduleId` and `slug` from the public API

**Problem:** Every `register_route` call takes `moduleId` (which the framework already knows) and `slug` (which is always equal to the module ID in practice). Both are implementation leakage.

**Solution:**
- The framework injects `moduleId` automatically inside `createPublicWeb` when it builds the capability function. Hook authors never see it.
- `slug` is derived from the module ID internally. The DB still stores routes keyed by `(moduleId, path)` to preserve per-module cleanup semantics on uninstall.
- Public signatures become:
  ```typescript
  register_route({ type, path, targetHost?, targetPort?, websocket? })
  upload_static_assets({ path, sourceDir })
  publishStaticSite({ path, sourceDir, clientConfig? })
  registerReverseProxy({ path, targetHost, targetPort, websocket? })
  unregister_routes()   // unregisters all routes for THIS module
  ```
- Multiple static sites from one module are disambiguated by `path` alone — `/lunacycle` vs `/lunacycle/admin`.

### D6. Auto-log capability calls at the framework layer

**Problem:** Every capability call is wrapped in `logger.info('Calling X...')` boilerplate.

**Solution:** Wrap each capability function with a logging decorator at the point where `createPublicWeb`, `createIdp`, etc. build their method tables. The decorator:

1. Logs `→ <capability>.<method>` at **info** level before the call. **Method names only — no payload.** No request parameters are logged by the auto-logger, because request parameters can contain secrets (`create_user({ password: '...' })`, `create_oidc_client({ client_secret: '...' })`) and maintaining a per-method allow-list is fragile. Authors who want to debug specific payloads can always log them explicitly at debug level.
2. Awaits the method.
3. On success, logs `✓ <capability>.<method>` at **info** level. Result summary is also omitted for the same reason.
4. On error, logs `✗ <capability>.<method>: <error message>` at **error** level and re-throws. The error message is propagated; callers are responsible for not putting secrets in their error messages.

**What's still up to the module author:**
- Semantic narrative: "Creating default admin user if not exists", "OIDC client already exists — reusing"
- Warnings about unusual state: "No build artifacts directory configured, skipping static asset upload"
- Debug-level detail the author thinks future debuggers will want (including payload contents, at their discretion)

**Implementation:** The wrapper is a higher-order function that takes a method and returns a wrapped version. Applied once at capability factory time, not per-call. Minimal runtime overhead.

**Logger plumbing — factories take `logger` as an explicit parameter.** The auto-logging wrapper needs a `HookLogger` instance to write to. Every capability factory (`createPublicWeb`, `createIdp`, `createFirewall`, etc.) takes `logger` as part of its construction parameters alongside `config`, `secrets`, etc. Capability-loader.ts constructs the factory with the hook's logger, so the wrapper captures it in a closure and uses it for every call from that hook invocation.

```typescript
// before
createPublicWeb({ config, secrets, routeOps })

// after
createPublicWeb({ config, secrets, logger, routeOps })
```

The alternative (applying the wrapper at hook-invocation time with a more dynamic logger-passing mechanism) was rejected as too magic. Explicit construction parameters make the logger visible as a dependency and keep the factory's lifecycle obvious.

### D7. Derive hook return type from the contract signature

**Problem:** `Record<string, unknown>` as a hook return type says "I don't know what your contract expects."

**Solution:** Derive the return type from the combination of `conductor_contract` version + hook name + entry in the contract's hook signature map.

```typescript
// packages/capabilities/src/contracts.ts  (re-exports from apps/conductor)
import type { V1_HOOKS } from '@conductor/backend/manifest/contracts/v1';

type HookOutputShape<
  Version extends '1.0',
  Hook extends keyof (typeof V1_HOOKS)
> = {
  [K in keyof (typeof V1_HOOKS)[Hook]['outputs']]:
    (typeof V1_HOOKS)[Hook]['outputs'][K]['required'] extends true
      ? InferTypeFromContractField<(typeof V1_HOOKS)[Hook]['outputs'][K]>
      : InferTypeFromContractField<(typeof V1_HOOKS)[Hook]['outputs'][K]> | undefined;
};
```

In practice this resolves to:
- `on_install`, `on_uninstall`, `container_created`, `health_check`, `validate_config` → `void` (no required outputs in v1.0)
- `on_backup` → `{ artifact_count: number; size_bytes: number; schema_version: string }`
- `on_backup_analyze` → same as `on_backup`
- `on_restore` → `{ restored_items: number }`

**Usage:**
```typescript
export default defineHook({
  hook: 'on_backup' as const,
  handler: async ({ inputs }) => {
    // inputs.backup_dir: string  (required per v1.0 contract)
    // ...
    return {
      artifact_count: 5,
      size_bytes: 12345,
      schema_version: '1.0.0',
    };
    // Missing any field → TS error
  },
});

export default defineHook({
  hook: 'on_install' as const,
  handler: async ({ config, capabilities }) => {
    // ...
    // no return statement — return type is void
  },
});
```

The `hook` name is declared in `defineHook`'s config so the helper can pick the right output shape. The contract v1.0 output types are encoded as TypeScript types in `packages/capabilities/src/contracts.ts`, re-exported from the backend's `apps/conductor/src/manifest/contracts/v1.ts`.

### D8. `defineCapabilityFunction` helper for capability providers

**Problem:** `defineHook` is the helper for modules that *consume* capabilities. But modules that *provide* capabilities (like authentik's `idp-functions.ts` or namecheap's `register-host.ts`) also deserve the same ergonomic treatment: typed config, typed secrets, access to a logger, and framework-managed auto-logging around each method they expose. Today they're plain TypeScript factories with hand-written parameter types.

**Solution:** `@conductor/capabilities` exports a `defineCapabilityFunction` helper that capability providers use to declare their factory:

```typescript
// packages/capabilities/src/define-capability-function.ts
import type { HookLogger } from './types';

export interface CapabilityFactoryContext<Config, Secrets> {
  config: Config;
  secrets: Secrets;
  logger: HookLogger;
}

export function defineCapabilityFunction<
  CapName extends keyof CapabilityRegistry,
  Config extends Record<string, unknown>,
  Secrets extends Record<string, string>,
>(def: {
  capability: CapName;
  handler: (ctx: CapabilityFactoryContext<Config, Secrets>) => CapabilityRegistry[CapName];
}): (ctx: CapabilityFactoryContext<Config, Secrets>) => CapabilityRegistry[CapName];
```

The helper does three things:

1. **Ties the factory to its capability name.** The return type is inferred from `CapabilityRegistry[CapName]`, so if authentik declares `capability: 'idp'`, the TypeScript compiler *requires* the factory to return an object matching `IdpCapability`. Forgetting a method or typing one wrong is a compile-time error.
2. **Injects the logger automatically.** The factory gets a logger in its construction context (see D6). No need to thread a `console.log`-style fallback or accept an optional parameter.
3. **Wraps the returned method table with the auto-logging decorator** from D6. Providers don't need to write any logging code themselves; their method tables get wrapped automatically at construction time.

**Usage (authentik's `idp-functions.ts` migrated):**

```typescript
// modules/authentik/scripts/idp-functions.ts
import { defineCapabilityFunction } from '@conductor/capabilities';
import type { AuthentikConfig } from '../conductor/types'; // generated per D2

interface AuthentikSecrets {
  authentik_bootstrap_token: string;
}

export default defineCapabilityFunction({
  capability: 'idp' as const,
  handler: ({ config, secrets, logger }) => {
    const apiUrl = `http://${config.container_ip}:9000`;
    const token = secrets.authentik_bootstrap_token;

    return {
      async create_oidc_client(request) {
        // TS knows `request` is CreateOidcClientRequest from IdpCapability
        // ... implementation ...
        return { client_id, client_secret, provider_id, application_slug };
      },
      async revoke_oidc_client(request) {
        // ...
      },
      async create_user(request) {
        // ...
      },
    };
  },
});
```

Compare to the current `createIdp` factory: the new version has typed `config`, typed `secrets`, an injected `logger`, auto-logged methods, and compile-time enforcement that the return shape matches `IdpCapability` (which lives in `@conductor/capabilities`, not redeclared locally).

**What `defineCapabilityFunction` does NOT change:**
- The registration in `apps/conductor/src/hooks/capability-loader.ts:CAPABILITY_MODULE_MAP` is unaffected. The loader still imports the module's default export and calls it with a context. The change is purely in the authoring experience.
- The capability function data model (`provides.capabilities[].data`, `$capability:` template resolution) is unchanged. See Non-Goals.

**Migration:** All existing capability factories (`createPublicWeb`, `createIdp`, `createFirewall`, plus namecheap's `register-host.ts`) migrate to `defineCapabilityFunction` in Phase 8, alongside the hook script migrations.

---

## Implementation Plan

Phased to keep each piece reviewable and landable. Earlier phases are non-breaking additions; later phases require coordinated updates across every module.

### Phase 1 — Type exports, `defineHook`, and `defineCapabilityFunction` helpers (non-breaking)

- Add `PublicWebCapability`, `IdpCapability`, `DnsRegistrarCapability`, `FirewallCapability` interface types to `packages/capabilities/src/`. Each one lives alongside the existing factory (e.g. `public-web.ts` exports both `createPublicWeb` and `PublicWebCapability`).
- Add `packages/capabilities/src/capability-registry.ts` with the `CapabilityRegistry` type mapping capability names to their interface types.
- Add `packages/capabilities/src/define-hook.ts` with the `defineHook` helper and `TypedHookContext` type. The helper at runtime is a thin wrapper:
  ```typescript
  export function defineHook(def) {
    return async (rawCtx: HookContext) => {
      // Optional: assert required capabilities are present (D3)
      return def.handler(rawCtx as TypedHookContext);
    };
  }
  ```
- Add `packages/capabilities/src/define-capability-function.ts` with the `defineCapabilityFunction` helper (D8). This is the parallel authoring helper for capability *providers*. Its return type is inferred from `CapabilityRegistry[CapName]` so the compiler enforces the method table shape. The helper body is also a thin wrapper at runtime, but it applies the auto-logging decorator from D6 (which only becomes active when Phase 6 lands — until then, the wrapper is a no-op).
- Export everything from `packages/capabilities/src/index.ts`.
- Add unit tests: (a) a test consumer module uses `defineHook` with `requires: ['public_web']` and verifies that `capabilities.public_web.register_route` is type-checked; (b) a test provider module uses `defineCapabilityFunction({ capability: 'public_web', ... })` and verifies that missing a method or typing one wrong is a TypeScript error.

**Exit criteria:** Any module can import `defineHook`, `defineCapabilityFunction`, and interface types and migrate to the new pattern at its own pace. Existing raw `async function(context)` hooks and plain factory exports continue to work unchanged.

### Phase 2 — Config codegen from `variables.owns` (opt-in)

- Add `apps/conductor/scripts/generate-module-types.ts` that reads a module's `manifest.yml` and writes `<module-dir>/conductor/types.d.ts` with a `<ModuleName>Config` interface.
- Add a package.json script: `"module:types": "bun run scripts/generate-module-types.ts"`.
- Hook the generator into `module import`: when a module is imported, the generator runs automatically and writes `types.d.ts` into the extracted module directory. Authors don't need to remember to run it.
- Add a CI check: `bun run module:types --check <module-dir>` compares the committed `types.d.ts` to what would be generated from the current manifest, failing if they diverge.
- Document the new file in `MODULE_DEVELOPMENT_GUIDE.md`.

**Exit criteria:** Any module that imports its generated `Config` type gets a strongly-typed `config` parameter in its hooks. Modules that don't import the generated type work unchanged.

### Phase 3 — Enforce required capabilities at runtime (D3)

- Add a pre-flight check in `invokeHook` that iterates `requires.capabilities` from the manifest, looks each up in `context.capabilities`, and fails fast if any is missing. Error message includes the name of the missing capability and a suggestion for how to install a provider.
- Add manifest schema support for `optional.capabilities` (new top-level field alongside `requires`).
- Update `loadCapabilityFunctions` to populate both required and optional capabilities in the context. Required ones that can't be loaded fail the hook; optional ones that can't be loaded become `undefined`.
- Update `validate.ts` to reject unknown capability names in both `requires.capabilities` and `optional.capabilities`.
- Update the V1 contract to document that `optional.capabilities` is a v1.x additive field (no contract version bump needed).

**Exit criteria:** `invokeHook` fails before calling the handler if any required capability is missing. The `if (idp) { ... }` pattern in existing modules becomes unnecessary for required capabilities (though still works during the migration window).

### Phase 4 — Higher-level capability operations (D4)

- Implement `publishStaticSite` and `registerReverseProxy` in `packages/capabilities/src/public-web.ts`. Both are composed from the existing primitives.
- Add the `clientConfig` injection logic: before uploading, write `config.js` with `window.__MODULE_CONFIG__ = {...}` into `sourceDir`. Document the convention in the guide.
- Add unit tests for both new operations, including the config.js injection path.
- Consider similar higher-level additions for other capabilities if they have obvious common patterns:
  - `IdpCapability.setupOidcClient(...)` — wraps `create_oidc_client` + default group creation + user seeding?
  - `DnsRegistrarCapability.registerHost(...)` — already exists as a function, but maybe add a high-level `registerAutoManagedRecord(...)` that handles renewal?
  - Defer these — only ship `public_web`'s high-level ops in this phase.

**Exit criteria:** Lunacycle's `setup-web.ts` can be rewritten using only high-level ops and is ~70% shorter.

### Phase 5 — Remove `moduleId`/`slug` boilerplate (D5, breaking)

- Modify `createPublicWeb` to accept `moduleId` as a factory-time parameter (captured in a closure), not as a per-call argument.
- Update `capability-loader.ts` to pass `moduleId` when instantiating the capability factory.
- Remove `moduleId` and `slug` from the public request types (`RegisterRouteRequest`, `UploadStaticAssetsRequest`, etc.).
- Internal DB operations continue to key by module ID, but now they get it from the closure.
- Update every existing module that calls these functions (currently just `modules/lunacycle`; no in-repo modules use `public_web` via hook scripts yet).

**Exit criteria:** Public signatures no longer mention `moduleId` or `slug`. Existing tests pass against updated signatures.

### Phase 6 — Auto-log capability calls (D6)

- Add a `wrapWithLogging(methods, logger, capabilityName)` helper in `packages/capabilities/src/logging.ts`.
- Update every capability factory (`createPublicWeb`, `createIdp`, `createFirewall`, `register-host`) to take `logger` as part of its construction parameters. This is a breaking change to the factory signatures; `capability-loader.ts` is updated to pass the hook's logger when instantiating each factory.
- The `defineCapabilityFunction` helper from Phase 1 now applies `wrapWithLogging` at runtime when the factory is invoked, so providers migrated to `defineCapabilityFunction` get auto-logging automatically without any code change inside their factories.
- For factories not yet migrated to `defineCapabilityFunction` (during the transition), apply `wrapWithLogging` manually at the end of the factory before returning the methods object.
- The wrapper logs method names only (no payload, no request parameters, no result summary). This avoids leaking secrets entirely and means no allow-list maintenance.
- Error propagation: catch, log `✗ <capability>.<method>: <error.message>` at error level, re-throw. Error messages themselves are the caller's responsibility; if your capability function throws an error containing a secret, that's a bug to fix at the source, not in the logger.

**Exit criteria:** Running lunacycle's `on_install` hook with the new API produces framework-logged step markers without any `logger.info('Calling X...')` calls in the hook code.

### Phase 7 — Typed hook return values (D7)

- Encode the V1 contract's output shapes as TypeScript types in `packages/capabilities/src/contracts.ts`.
- Update `defineHook` to accept a `hook` name and derive the handler's return type from the contract.
- Update `executor.ts`'s `validateHookOutputs` to match (it already checks required fields; the type-level change is purely for authoring ergonomics).
- Migrate lunacycle to `defineHook({ hook: 'on_install', ... })` — no return statement needed (void).

**Exit criteria:** Every hook in lunacycle declares its hook name explicitly via `defineHook`, and TypeScript errors on any return shape mismatch.

### Phase 8 — Migrate existing modules, remove raw pattern, update the guide (breaking)

- Rewrite `modules/lunacycle/conductor/scripts/setup-web.ts` using the full new API as the canonical example.
- Rewrite `modules/authentik/scripts/setup-admin.ts`, `teardown.ts`, `backup.ts`, `restore.ts`, `health-check.ts` to use `defineHook` + typed config.
- Rewrite `modules/caddy/scripts/setup-network.ts` and `health-check.ts`.
- Rewrite `modules/namecheap/scripts/health-check.ts`.
- Rewrite `modules/greenwave/scripts/validate-config.ts` and `health-check.ts`.
- Rewrite `modules/iptables/scripts/validate-config.ts` and `health-check.ts`.
- Rewrite `modules/homebridge` hooks (if any).
- **Migrate capability providers to `defineCapabilityFunction`:**
  - `modules/authentik/scripts/idp-functions.ts` — use `defineCapabilityFunction({ capability: 'idp', ... })`.
  - `modules/namecheap/scripts/register-host.ts` — use `defineCapabilityFunction({ capability: 'dns_registrar', ... })`.
  - Any firewall providers (`iptables`, `greenwave`) — same.
- **Remove the raw `async function(context)` compatibility path from the executor.** After Phase 8, `apps/conductor/src/hooks/executor.ts` only accepts default exports that look like `defineHook` outputs. The executor enforces this with a runtime check: the imported default export must have a specific brand/symbol that `defineHook` attaches. Scripts that forget to use `defineHook` fail with a clear error message pointing at the migration guide.
- Update `MODULE_DEVELOPMENT_GUIDE.md` "Capability Functions" and "Hooks" sections to show `defineHook` and `defineCapabilityFunction` as the only supported patterns. Remove any lingering references to the raw `async function(context)` pattern.
- Update the Quick Start example to use `defineHook`.

**Exit criteria:** No module uses the raw `async function(context: HookContext)` pattern or plain capability factory exports. The executor rejects hook scripts that don't use `defineHook`. All modules import `defineHook`/`defineCapabilityFunction` from `@conductor/capabilities`, use generated config types, and use high-level capability operations.

---

## Critical Files

### New files
- `packages/capabilities/src/define-hook.ts` — the `defineHook` helper and `TypedHookContext` type
- `packages/capabilities/src/define-capability-function.ts` — the `defineCapabilityFunction` helper for capability providers (D8)
- `packages/capabilities/src/capability-registry.ts` — `CapabilityRegistry` type mapping names to interfaces
- `packages/capabilities/src/idp.ts` — `IdpCapability` interface + `CreateOidcClientRequest` etc. request types
- `packages/capabilities/src/dns-registrar.ts` — `DnsRegistrarCapability` interface
- `packages/capabilities/src/firewall.ts` — `FirewallCapability` interface
- `packages/capabilities/src/logging.ts` — `wrapWithLogging` helper
- `packages/capabilities/src/contracts.ts` — contract signature types, re-exported from the backend
- `apps/conductor/src/cli/commands/module-types.ts` — `conductor module types generate|check` CLI commands
- `apps/conductor/src/services/module-types-generator.ts` — the codegen logic (shared between the CLI command and the auto-regen on `module import`)
- `modules/<each>/conductor/types.d.ts` — generated config types (committed)

### Modified files
- `packages/capabilities/src/public-web.ts` — add `PublicWebCapability` interface, `publishStaticSite`, `registerReverseProxy`, remove `moduleId`/`slug` from public signatures, take `logger` as a factory parameter, migrate to `defineCapabilityFunction`
- `packages/capabilities/src/types.ts` — keep `HookContext` as the raw shape; add `TypedHookContext<Config, Caps>` alongside
- `packages/capabilities/src/index.ts` — re-export everything (interfaces, `defineHook`, `defineCapabilityFunction`, etc.)
- `apps/conductor/src/hooks/types.ts` — keep raw `HookContext`; the helpers live in `packages/capabilities`
- `apps/conductor/src/hooks/executor.ts` — pre-flight capability check (D3); Phase 8 removes raw-function support and requires `defineHook` brand on the default export
- `apps/conductor/src/hooks/capability-loader.ts` — pass `moduleId` as factory closure, pass `logger` to each factory, populate required + optional capabilities
- `apps/conductor/src/manifest/schema.ts` — add `optional.capabilities` top-level field (parallel to `requires.capabilities`)
- `apps/conductor/src/manifest/validate.ts` — validate capability names in both `requires.capabilities` and `optional.capabilities`
- `apps/conductor/src/manifest/contracts/v1.ts` — export output type signatures for D7
- `apps/conductor/src/module/import.ts` — auto-regenerate types as part of the import flow (belt-and-suspenders for D2)
- `modules/authentik/scripts/idp-functions.ts` — no longer redefines `IdpCapability`; migrates to `defineCapabilityFunction({ capability: 'idp', ... })`
- `modules/namecheap/scripts/register-host.ts` — migrates to `defineCapabilityFunction({ capability: 'dns_registrar', ... })`
- Every hook script under `modules/*/scripts/` and `modules/*/conductor/scripts/` — migrated to `defineHook`
- `design/MODULE_DEVELOPMENT_GUIDE.md` — updated docs (new `defineHook` / `defineCapabilityFunction` sections, removed raw-pattern references)

### Reference files
- `packages/capabilities/src/types.ts` — current `HookContext` definition
- `apps/conductor/src/hooks/capability-loader.ts` — how capabilities get loaded today
- `modules/authentik/scripts/idp-functions.ts` — reference factory implementation
- `modules/lunacycle/conductor/scripts/setup-web.ts` — the file that motivated this design

---

## Decisions

All open questions from review rounds 1 and 2 are resolved. Decisions captured here for traceability:

- **D2 — codegen vs runtime-only:** codegen is the right choice. Manifest stays the source of truth; types are generated via a CLI command and committed.
- **D2 — CLI command shape:** `conductor module types generate <path>` is the primary developer command. `conductor module import <path>` regenerates types as a safety net. `conductor module types check <path>` is the CI drift check.
- **D2 — complex variable types:** emit `unknown[]` for `type: array` and `Record<string, unknown>` for `type: object`. Richer sub-item type declarations (e.g. `items:` on arrays) can be added later without breaking existing manifests.
- **D3 — `optional.capabilities` placement:** top-level `optional:` block, parallel to `requires:`. Declaring per-entry `optional: true` flags would be more compact but less discoverable; the parallel structure reads better and matches the `requires` keyword users already learn.
- **D4 — `clientConfig` opinionation:** ship it as an opinionated default in `public_web.publishStaticSite`. Modules that need a different convention fall back to the lower-level `upload_static_assets` primitive.
- **D6 — payload logging:** method names only. No request parameters, no result summaries in auto-logs. Authors can always log specific details themselves at debug level.
- **D6 — capability factories take `logger` explicitly:** Option A. All capability factory functions (`createPublicWeb`, `createIdp`, etc.) take `logger` as part of their construction parameters. No runtime magic — the logger is a visible dependency.
- **D8 — `defineCapabilityFunction` helper included in scope:** new decision added in round 2. See D8 below.
- **Phase 8 — `defineHook` replaces the raw `async function` pattern:** after Phase 8 lands, the executor only accepts `defineHook` outputs. Raw `async function(context: HookContext)` is no longer a supported pattern. The migration path keeps both working during Phases 1–7 so individual modules can be ported one at a time.

---

## Non-Goals

Explicitly *not* in scope for this design:

- **Hot-reload of hook scripts.** Hook scripts are dynamically imported once per hook invocation and not cached between invocations. That stays as-is.
- **Sandboxing or security isolation of hook scripts.** Hooks run in the same Bun process as Conductor and have full filesystem/network access. That's a separate (much bigger) conversation.
- **A plugin system for adding new well-known capability names.** `CapabilityRegistry` is hardcoded in `@conductor/capabilities`. Adding a new capability requires a small PR to that package. Dynamic extension is a future concern.
- **Rewriting the capability function *data* model.** `provides.capabilities[].data`, `$capability:` template resolution, the `loadCapabilityFunctions` dispatch in `capability-loader.ts` — all of that stays. This design is only about the authoring ergonomics of hook scripts.
- **Changing the contract versioning system.** Contract v1.0 is the baseline for this design. Any changes to canonical hook signatures would still require a new contract version per MANIFEST_V2 D6.
- **UI for visualizing hook execution or capability graphs.** This design is purely about the TypeScript API surface for module authors.
