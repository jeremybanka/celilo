# Module Import Fix — Monorepo Restructure + @conductor/capabilities

**Design doc:** `apps/conductor/designs/MODULE_IMPORT_FIX.md` (after restructure)

## Phase 1: Directory Restructure

**Status:** Pending

Move to standard monorepo layout using `git mv`.

### Tasks

- [ ] `git mv conductor/backend apps/conductor`
- [ ] `git mv conductor/modules modules`
- [ ] `git mv conductor/e2e e2e`
- [ ] Move `conductor/conductor` CLI wrapper to repo root
- [ ] Create root `package.json` with workspaces: `["apps/*", "packages/*"]`
- [ ] Update `conductor` CLI wrapper to reference `apps/conductor/src/cli/index.ts`
- [ ] Update `apps/conductor/package.json` name if needed
- [ ] Run `bun install` to re-link
- [ ] `bunx tsc --noEmit` passes
- [ ] `bunx biome check src/` passes
- [ ] `bun test` passes
- [ ] `bun run test:integration` passes

---

## Phase 2: Create @conductor/capabilities Package

**Status:** Pending

### Tasks

- [ ] Create `packages/capabilities/package.json` (`@conductor/capabilities`)
- [ ] Create `packages/capabilities/tsconfig.json`
- [ ] Create `packages/capabilities/src/types.ts` — HookContext, HookLogger, HookResult, WebRoute
- [ ] Create `packages/capabilities/src/utils.ts` — shellEscape
- [ ] Create `packages/capabilities/src/public-web.ts` — createPublicWeb + caddyfile generator + route validation
- [ ] Create `packages/capabilities/src/index.ts` — re-export everything
- [ ] Add `"@conductor/capabilities": "workspace:*"` to `apps/conductor/package.json`
- [ ] Add `drizzle-orm` dependency to `packages/capabilities/package.json`
- [ ] Run `bun install`
- [ ] `bunx tsc --noEmit` passes

---

## Phase 3: Build Route Operations and Wire Capability Loader

**Status:** Pending

Inject DB operations into `createPublicWeb` instead of raw DB access.

### Tasks

- [ ] Define `RouteOps` interface in `packages/capabilities/src/public-web.ts`
  - `getRoutes(moduleId)`, `getAllRoutes()`, `upsertRoute(route)`, `deleteRoute(moduleId, path)`, `deleteRoutesBySlug(slug)`
- [ ] Update `createPublicWeb` to receive `{ config, secrets, routeOps }` instead of calling `getDb()`
- [ ] Build `buildRouteOps(db)` function in `apps/conductor/src/hooks/capability-loader.ts`
- [ ] Update capability-loader: for `public_web`, use framework `createPublicWeb` with injected route ops (no dynamic import)
- [ ] Remove `public_web` entry from `CAPABILITY_MODULE_MAP` (no longer dynamically loaded)
- [ ] Delete `modules/caddy/scripts/public-web-functions.ts`
- [ ] Delete `modules/caddy/scripts/caddyfile-generator.ts`
- [ ] Move `modules/caddy/scripts/caddyfile-generator.test.ts` to `packages/capabilities/` (or rewrite)
- [ ] `bun test` passes
- [ ] `bun run test:integration` passes

---

## Phase 4: Update All Module Imports

**Status:** Pending

Change all 12 `import type { HookContext } from '../../../backend/src/hooks/types'` to `from '@conductor/capabilities'`.

### Tasks

- [ ] `modules/caddy/scripts/health-check.ts`
- [ ] `modules/caddy/scripts/setup-network.ts`
- [ ] `modules/namecheap/scripts/register-host.ts`
- [ ] `modules/namecheap/scripts/health-check.ts`
- [ ] `modules/iptables/scripts/health-check.ts`
- [ ] `modules/iptables/scripts/validate-config.ts`
- [ ] `modules/greenwave/scripts/health-check.ts`
- [ ] `modules/greenwave/scripts/validate-config.ts`
- [ ] `modules/authentik/scripts/setup-admin.ts`
- [ ] `modules/authentik/scripts/health-check.ts`
- [ ] `modules/authentik/scripts/teardown.ts`
- [ ] `modules/caddy/scripts/caddyfile-generator.ts` `type WebRoute` import (if file still exists as test helper)
- [ ] Archive modules (`modules/archive/*/scripts/*.ts`) — update or leave (won't break, type-only)
- [ ] `bun test` passes
- [ ] `bun run test:integration` passes

---

## Phase 5: Fix All Path References

**Status:** Pending

Update every reference to the old directory structure.

### Tasks

- [ ] **CLAUDE.md** — Update all paths (`conductor/backend/` → `apps/conductor/`, `conductor/modules/` → `modules/`, `conductor/e2e/` → `e2e/`)
- [ ] **CLAUDE.md** — Add rule: "Modules must not import from Conductor. Use `@conductor/capabilities` for types."
- [ ] **design/TECHNICAL_DESIGN_MODULE_LIFECYCLE.md** — Update file structure examples and import patterns
- [ ] **design/MODULE_DEVELOPMENT_GUIDE.md** — Update import examples in hook/capability sections
- [ ] **E2E docker-compose generator** (`e2e/src/docker-compose-generator.ts`) — Update mount paths
- [ ] **E2E Dockerfiles** (`e2e/docker/Dockerfile.management` etc.) — Update COPY/mount paths
- [ ] **E2E container-manager.ts** — Update paths to compose files, configs
- [ ] **E2E network-builder.ts** — Update any hardcoded paths
- [ ] **E2E test files** — Update module import paths (`/conductor/modules/` → `/modules/`)
- [ ] **Integration test paths** — Update `../modules/` references
- [ ] **apps/conductor/src/config/paths.ts** — Update default module storage path if hardcoded
- [ ] `.claude/settings.local.json` — Update if it references old paths
- [ ] `bun run test:completion` passes

---

## Phase 6: Full Verification

**Status:** Pending

### Tasks

- [ ] `bunx tsc --noEmit` — zero type errors
- [ ] `bunx biome check src/` — zero lint errors
- [ ] `bun test` — all unit tests pass
- [ ] `bun run test:integration` — all integration tests pass
- [ ] `bun run test:completion` — completion coverage passes
- [ ] E2E: `caddy-deploy.test.ts` passes
- [ ] E2E: `authentik-deploy.test.ts` passes
- [ ] CLI: `./conductor module list` works from repo root
- [ ] Design doc updated with any deviations
- [ ] Commit
