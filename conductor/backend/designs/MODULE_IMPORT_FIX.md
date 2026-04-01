# Module Script Import Fix — Monorepo Restructure + @conductor/capabilities

## Context

Module scripts import Conductor backend code via relative paths like `import { getDb } from '../../../backend/src/db/client'`. These paths break when modules are copied to the data directory during deployment. Additionally, the current directory layout (`conductor/backend/`, `conductor/modules/`, `conductor/e2e/`) doesn't follow monorepo conventions and makes shared packages awkward.

## Principle

**Modules must not import anything from Conductor.** Types and capability interfaces come from `@conductor/capabilities`. Backend functionality is injected at runtime.

## Directory Restructure

### Before
```
infra/
├── conductor/
│   ├── backend/        # app + CLI
│   ├── modules/        # module definitions
│   ├── e2e/            # end-to-end tests
│   └── conductor       # CLI wrapper script
├── design/             # architecture docs
├── plans/              # implementation plans
└── reference_implementation/
```

### After
```
infra/
├── apps/
│   └── conductor/      # was conductor/backend (app + CLI)
├── packages/
│   └── capabilities/   # NEW: @conductor/capabilities
├── modules/            # was conductor/modules
├── e2e/                # was conductor/e2e
├── design/             # unchanged
├── plans/              # unchanged
├── reference_implementation/  # unchanged
├── package.json        # NEW: workspace root
├── conductor           # CLI wrapper script (moved up)
└── CLAUDE.md           # unchanged (at repo root)
```

### Move map

| Before | After | Notes |
|---|---|---|
| `conductor/backend/` | `apps/conductor/` | Main app, all `src/` code |
| `conductor/modules/` | `modules/` | Module definitions |
| `conductor/e2e/` | `e2e/` | E2E test environment |
| `conductor/conductor` | `conductor` | CLI wrapper script (update paths inside) |
| `conductor/backend/designs/` | `apps/conductor/designs/` | Moves with backend |
| `conductor/backend/test-integration/` | `apps/conductor/test-integration/` | Moves with backend |
| `conductor/backend/test-fixtures/` | `apps/conductor/test-fixtures/` | Moves with backend |
| (new) | `packages/capabilities/` | Shared types + public-web |
| (new) | `package.json` | Workspace root |

### Workspace root `package.json`

```json
{
  "name": "infra",
  "private": true,
  "workspaces": ["apps/*", "packages/*"]
}
```

### `packages/capabilities/` structure

```
packages/capabilities/
├── package.json        # @conductor/capabilities
├── tsconfig.json
└── src/
    ├── index.ts        # Re-exports everything
    ├── types.ts        # HookContext, HookLogger, HookResult, WebRoute
    ├── public-web.ts   # createPublicWeb + caddyfile generator
    └── utils.ts        # shellEscape
```

### What moves into `@conductor/capabilities`

| Source | Destination | What |
|---|---|---|
| `backend/src/hooks/types.ts` (HookContext, HookLogger, HookResult) | `packages/capabilities/src/types.ts` | Hook type definitions |
| `backend/src/db/schema.ts` (WebRoute type only) | `packages/capabilities/src/types.ts` | Route type |
| `modules/caddy/scripts/public-web-functions.ts` | `packages/capabilities/src/public-web.ts` | Capability implementation |
| `modules/caddy/scripts/caddyfile-generator.ts` | `packages/capabilities/src/public-web.ts` | Caddyfile generation |
| `backend/src/capabilities/route-validation.ts` | `packages/capabilities/src/public-web.ts` | Route validation (internal) |
| `backend/src/utils/shell.ts` (shellEscape) | `packages/capabilities/src/utils.ts` | Shell escape utility |

### DB access via injected route operations

`createPublicWeb` receives purpose-built DB operations instead of raw `getDb()`:

```typescript
interface RouteOps {
  getRoutes(moduleId: string): WebRoute[];
  getAllRoutes(): WebRoute[];
  upsertRoute(route: { slug: string; moduleId: string; path: string; type: string; targetHost?: string; targetPort?: number; contentHash?: string }): void;
  deleteRoute(moduleId: string, path: string): void;
  deleteRoutesBySlug(slug: string): void;
}

// capability-loader.ts builds these from the backend's DB
const routeOps = buildRouteOps(db);
createPublicWeb({ config, secrets, routeOps });
```

### Module imports (before → after)

All 12 hook scripts:
```typescript
// Before
import type { HookContext } from '../../../backend/src/hooks/types';

// After
import type { HookContext } from '@conductor/capabilities';
```

## Things that need updating

### E2E Docker mounts

The management container currently mounts `conductor/` as `/conductor/`. After restructure, we need to mount the entire repo or adjust paths:

| Before | After |
|---|---|
| `/conductor/backend/` | `/apps/conductor/` |
| `/conductor/modules/` | `/modules/` |
| `/conductor/e2e/` | `/e2e/` |

The docker-compose generator and Dockerfiles need updating.

### CLI wrapper script

The `conductor` script references `conductor/backend/src/cli/index.ts`. After move, it becomes `apps/conductor/src/cli/index.ts`.

### CLAUDE.md

- Update all path references (`conductor/backend/` → `apps/conductor/`, `conductor/modules/` → `modules/`)
- Add module import rule: "Modules must not import from Conductor. Use `@conductor/capabilities` for types."
- Update test commands (working directory changes)

### Test paths

- Integration tests reference `../modules/` — path changes to `../../modules/`
- E2E tests reference `/conductor/modules/` — changes to `/modules/`

### Design docs

- `design/TECHNICAL_DESIGN_MODULE_LIFECYCLE.md` — update file structure examples
- `design/MODULE_DEVELOPMENT_GUIDE.md` — update import examples

## Implementation Plan

### Phase 1: Directory restructure (git mv)

- `git mv conductor/backend apps/conductor`
- `git mv conductor/modules modules`
- `git mv conductor/e2e e2e`
- Move CLI wrapper script
- Create root `package.json` with workspaces
- Run `bun install` to re-link

### Phase 2: Create @conductor/capabilities

- Create `packages/capabilities/` with types, public-web, utils
- Add `drizzle-orm` dependency
- Add workspace dependency in `apps/conductor/package.json`
- Move `createPublicWeb`, caddyfile generator, route validation into package
- Build route operations in capability-loader

### Phase 3: Update all imports

- Update all 12 module hook scripts: `from '@conductor/capabilities'`
- Update capability-loader to use framework `createPublicWeb`
- Remove deleted files from caddy module

### Phase 4: Fix all path references

- Update `conductor` CLI wrapper script
- Update E2E docker-compose generator and Dockerfiles
- Update CLAUDE.md paths
- Update design docs
- Update any hardcoded paths in test fixtures

### Phase 5: Verify everything

- `bun test` — all unit tests pass
- `bun run test:integration` — all integration tests pass
- `bun run test:completion` — completion tests pass
- `bunx biome check src/` — zero lint errors
- `bunx tsc --noEmit` — zero type errors
- E2E: `caddy-deploy.test.ts` passes
- E2E: `authentik-deploy.test.ts` passes
- CLI: `./conductor module list` works from repo root

## Risk Assessment

This is a large structural change. The main risks:
- **Missed path references** — grep won't catch everything (e.g., paths in YAML, comments, docs)
- **E2E Docker mounts** — the simulated network assumes a specific mount structure
- **Git history** — `git mv` preserves history but tools like `git log --follow` may not track across renames perfectly

Mitigation: run the full test suite at each phase boundary, not just at the end.
