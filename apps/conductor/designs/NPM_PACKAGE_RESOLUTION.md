# Design: Module Script Dependency Resolution

## Context

Module hook scripts (e.g. `setup-web.ts`, `health-check.ts`) import from
`@celilo/capabilities`:

```typescript
import { defineHook } from '@celilo/capabilities';
```

This works during development because the monorepo's workspace link
resolves the import from `apps/conductor/node_modules/@celilo/capabilities`.
But when Conductor is distributed as a CLI (`npm i -g @celilo/cli`) and
modules are deployed to an OS-specific data directory, there's no
`node_modules` anywhere in the module's ancestor path. The import fails:

```
Cannot find module '@celilo/capabilities' from
  '/Users/operator/Library/Application Support/conductor/modules/lunacycle/conductor/scripts/setup-web.ts'
```

This design addresses: **how does a deployed module script resolve its
npm imports when the CLI is installed globally?**

Scope: dependency resolution only. The `conductor` -> `k1ss` directory
rename and the `conductor/scripts/` -> `k1ss/hooks/` restructure are
tracked in a separate design doc.

## Current Data Directory Layout

The data directory uses OS-specific conventions (`src/config/paths.ts`):

| Platform | Default path | Convention |
|----------|---|---|
| **macOS** | `~/Library/Application Support/conductor` | Standard macOS app data location |
| **Linux** | `/var/lib/conductor` | FHS data directory for services |
| **Dev mode** (`ENVIRONMENT=dev`) | `./conductor-data` | Local working directory |

Override: `CONDUCTOR_DATA_DIR` env var takes precedence on all platforms.

Inside the data dir:

```
<data-dir>/
├── conductor.db           # SQLite database
├── master.key             # Encryption master key
└── modules/
    ├── authentik/          # Imported module files
    │   ├── manifest.yml
    │   ├── conductor/
    │   │   ├── scripts/    # ← import '@celilo/capabilities' fails here
    │   │   └── types.d.ts
    │   └── ...
    └── caddy/
        └── ...
```

The problem: `modules/authentik/conductor/scripts/setup-web.ts` says
`import '@celilo/capabilities'`, and node/bun walks up the directory
tree looking for `node_modules/@celilo/capabilities` — but nobody put it
anywhere in the ancestor chain.

## Options Considered

### Option A: NODE_PATH environment variable

Set `NODE_PATH` in the executor to include the CLI's own `node_modules`
before dynamically importing the script.

```typescript
// In executor.ts, before import(scriptPath):
process.env.NODE_PATH = join(CLI_INSTALL_DIR, 'node_modules');
```

**Pros:** No extra files on disk. Works without network access.

**Cons:**
- `NODE_PATH` is a legacy mechanism — bun may not honor it in all
  resolution modes.
- Finding the CLI's install dir reliably across global npm, npx, bunx,
  nix, and Homebrew installs is fragile.
- Couples resolution to the CLI's internal layout, which differs between
  package managers.

**Verdict:** Too brittle for a distributed tool.

### Option B: Per-module `node_modules` (recommended)

Each module's `conductor/scripts/` directory (future: `k1ss/hooks/`)
contains its own `package.json` declaring its dependencies. During
`module import`, the CLI runs `bun install` in that directory. Each
module gets fully isolated dependency resolution.

```
<data-dir>/modules/authentik/
├── manifest.yml
├── conductor/
│   ├── scripts/
│   │   ├── package.json          ← { "@celilo/capabilities": "^0.1.0", ... }
│   │   ├── node_modules/         ← resolved deps, isolated per module
│   │   ├── setup-admin.ts
│   │   ├── health-check.ts
│   │   └── idp-functions.ts
│   └── types.d.ts
├── terraform/
└── ansible/
```

**Pros:**
- **Full isolation.** Module A wants `puppeteer@1.0.0` and module B
  wants `puppeteer@3.0.0`? No conflict. Each module's `node_modules` is
  independent.
- **Standard resolution.** bun/node walks up from the script to its
  own `node_modules/`. No `NODE_PATH`, no hacks.
- **Module authors control their deps.** The `package.json` lives in
  their source tree, ships in the `.netapp` package, and gets installed
  on import. They can add any npm package they need.
- **Clean integrity boundary.** The `node_modules/` is per-module, so
  `module audit` can exclude it without worrying about cross-module
  contamination.

**Cons:**
- Disk duplication: `@celilo/capabilities` is installed once per module
  (~60 KB today). Acceptable for a homelab tool with <20 modules.
- Network required during `module import` (or bundled in `.netapp`).
- Each module needs a `package.json` even if it only needs
  `@celilo/capabilities`.

**Verdict:** Cleanest option. Isolated, standard, scales to arbitrary
module deps without cross-module conflicts.

### Option C: Shared `node_modules` in data directory

A single `package.json` + `node_modules` at the root of the data
directory. All module scripts resolve against it via walk-up.

**Pros:** One shared copy. No per-module install.

**Cons:**
- **Dependency conflicts.** If module A wants `puppeteer@1.0.0` and
  module B wants `puppeteer@3.0.0`, the shared `node_modules` can only
  satisfy one. npm/bun's hoisting may help for compatible ranges, but
  breaks for incompatible majors.
- All modules forced onto the same version of every shared dep.
- A single `bun install` failure blocks all modules.

**Verdict:** Works for `@celilo/capabilities` alone, but fundamentally
breaks once modules declare their own deps. Not future-proof.

### Option D: Bundle dependencies into `.netapp` packages

`k1ss package .` resolves the module's dependencies and bundles the
`node_modules` into the tarball.

**Pros:** Self-contained packages. Works fully offline. No network
required at import time.

**Cons:** Larger packages. Version pinning at build time. The
`node_modules` tree must be cross-platform compatible (native modules
like `better-sqlite3` are not).

**Verdict:** A good *optimization* on top of Option B — the module's
`package.json` is the source of truth, `k1ss package .` can optionally
pre-resolve deps into the tarball, and `k1ss module import` skips the
`bun install` if `node_modules/` is already present. Not mutually
exclusive with Option B.

## Recommended Design: Option B, with Option D as a future optimization

### How a module declares dependencies

The module's `conductor/scripts/` directory contains a `package.json`:

```json
{
  "private": true,
  "dependencies": {
    "@celilo/capabilities": "^0.1.0"
  }
}
```

For a module that needs additional deps (e.g. Playwright for browser
automation):

```json
{
  "private": true,
  "dependencies": {
    "@celilo/capabilities": "^0.1.0",
    "playwright": "^1.40.0"
  }
}
```

`private: true` prevents accidental publish. The `package.json` lives
in the module's source tree, is version-controlled by the module author,
and ships inside the `.netapp` package.

### Lifecycle

#### 1. Module authoring

The module author creates `conductor/scripts/package.json` alongside
their hook scripts. They run `bun install` locally during development
to resolve deps. The resulting `node_modules/` is `.gitignore`'d (not
committed) but available for local testing.

The `@celilo/capabilities` dep is the minimum required for any module
with hooks. The `k1ss module types generate` codegen step already
requires it. Future: a `k1ss module init` scaffold could auto-create
this `package.json`.

#### 2. `k1ss package .`

The packaging step includes `conductor/scripts/package.json` in the
tarball. It does NOT include `node_modules/` by default (keeping
packages small and platform-independent).

Future optimization (Option D): a `--bundle-deps` flag could resolve
deps and include `node_modules/` in the tarball for offline deploy.

#### 3. `k1ss module import <path-or-netapp>`

After extracting the module to `<data-dir>/modules/<id>/`, the import
step checks for `conductor/scripts/package.json`. If present:

```typescript
const scriptsDir = join(targetPath, 'conductor', 'scripts');
const pkgJsonPath = join(scriptsDir, 'package.json');

if (existsSync(pkgJsonPath) && !existsSync(join(scriptsDir, 'node_modules'))) {
  // Deps not pre-bundled — install them now
  execSync('bun install', { cwd: scriptsDir, timeout: 120_000 });
}
```

If `node_modules/` is already present (bundled via Option D's future
`--bundle-deps`), the install is skipped.

The FuelGauge progress indicator wraps the install step since it may
take several seconds on first run.

#### 4. `k1ss module deploy <name>` / `k1ss hook run <name> <hook>`

The executor calls `import(scriptPath)`. The script's
`import '@celilo/capabilities'` resolves to:

```
<data-dir>/modules/<id>/conductor/scripts/node_modules/@celilo/capabilities/
```

Standard bun/node resolution — walks up from the script to the nearest
`node_modules/` in the same directory. No code change in the executor.

#### 5. CLI version compatibility

The CLI knows which `@celilo/capabilities` version it's compatible with
(a constant like `EXPECTED_CAPABILITIES_VERSION`). During `module
import` or `module deploy`, it can read the module's
`conductor/scripts/node_modules/@celilo/capabilities/package.json` and
warn if the installed version is incompatible:

```
Warning: module 'authentik' has @celilo/capabilities@0.1.0 but this CLI
requires ^0.2.0. Run 'k1ss module import authentik' to upgrade.
```

This is a soft warning, not a hard block — the module may work fine with
an older capabilities version if no breaking changes were introduced.

### Path concerns

**macOS:** `~/Library/Application Support/conductor/modules/<id>/conductor/scripts/node_modules/`
The space in "Application Support" is handled by bun/node's module
resolution (it operates on the path as a string, not via shell
expansion). No escaping needed.

**Linux:** `/var/lib/conductor/modules/<id>/conductor/scripts/node_modules/`
Standard. No issues.

**Dev mode:** `./conductor-data/modules/<id>/conductor/scripts/node_modules/`
Works out of the box.

### Module audit impact

`module audit` already excludes framework-owned paths (see
`FRAMEWORK_OWNED_PATHS` in `src/module/packaging/audit.ts`). We add:
- `conductor/scripts/node_modules/` — excluded from extra-file detection
  (framework-managed, not part of the module's signed checksums)
- `conductor/scripts/package.json` — included in checksums (it's
  part of the module's source, authored by the module developer)

### What needs to change

| File | Change |
|---|---|
| `src/module/import.ts` | After copying files, check for `conductor/scripts/package.json` and run `bun install` if `node_modules/` is missing |
| `src/module/packaging/build.ts` | Add `node_modules` to `EXCLUDE_PATTERNS` so packages don't ship it by default |
| `src/module/packaging/audit.ts` | Add `conductor/scripts/node_modules/` to `FRAMEWORK_OWNED_PATHS` (or a broader `node_modules` exclusion) |
| Each active module | Add `conductor/scripts/package.json` with `@celilo/capabilities` dep |
| `packages/capabilities/package.json` | Already published as `@celilo/capabilities@0.1.0` |
| `src/hooks/executor.ts` | No change needed — standard resolution handles it |

### Migration for existing modules

Existing modules don't have `conductor/scripts/package.json`. The
migration is:

1. Add a `package.json` to each module's `conductor/scripts/` directory
   (can be automated via a script or done manually).
2. Re-import the module (`k1ss module import <path>`), which triggers
   `bun install`.
3. Or: the import step auto-generates a minimal `package.json` if one is
   missing, containing only `@celilo/capabilities`.

Option 3 is the most user-friendly: if the import step finds hook
scripts but no `package.json`, it creates a default one with just the
framework dep. Module authors who need more deps add them manually.

### Open questions

1. **Auto-generate `package.json` on import?** If a module has hook
   scripts but no `package.json`, should `module import` create a default
   one with `@celilo/capabilities`? This smooths the migration path but
   creates a file the module author didn't write. Recommendation: yes,
   with a log message explaining what happened.

2. **Air-gapped installs (low priority):** The `--bundle-deps` flag on
   `k1ss package .` would pre-resolve deps into the tarball. On import,
   the bundled `node_modules/` is extracted directly and no network call
   is needed. This is the Option D optimization layered on top of
   Option B. Not needed for v1.

3. **`conductor/scripts/` directory rename:** The rename to `k1ss/hooks/`
   is tracked separately. This design works regardless of the directory
   name — the `package.json` + `node_modules` pattern is the same
   whether the dir is called `scripts/` or `hooks/`.

4. **Package manager:** Sticking with `bun`. The CLI requires bun as a
   prerequisite (it's already a bun project). `bun install` is fast and
   resolves from the npm registry like npm does.

## Testing strategy

- Unit test: `module import` creates `node_modules/@celilo/capabilities/`
  inside the module's scripts directory when `package.json` exists.
- Unit test: `module import` auto-generates `package.json` when hook
  scripts exist but no `package.json` is present.
- Unit test: `module import` skips `bun install` when `node_modules/`
  already exists (pre-bundled case).
- Integration test: after import, a hook script that imports
  `@celilo/capabilities` resolves successfully.
- Integration test: `module audit` does not flag `node_modules/` as an
  extra file.
- Integration test: `k1ss package .` does not include `node_modules/`
  in the tarball.
