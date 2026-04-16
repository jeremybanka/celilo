# Design: Publishing @celilo/cli as an npm Package

## Context

External applications (e.g., lunacycle) need to:
1. Build `.netapp` packages from their module source (`celilo package ./`)
2. Run e2e deployment tests using `@celilo/e2e`

Both currently require the infra repo checked out locally. The management Docker container mounts `/celilo` from the host to access the CLI. This means `@celilo/e2e` is not standalone — it can't work without the infra repo.

**Goal:** A developer with only their app repo and `@celilo/e2e` as a devDependency can build .netapp packages and run e2e deployment tests. No infra repo required.

## Design Decisions

### 1. Runtime: bun-only or Node-compatible?

**Options:**
- **(A) Bun-only** — ship TypeScript source, require `bun` as a prerequisite. The CLI already uses bun-specific APIs (Bun.spawn, bun:sqlite, Bun.file).
- **(B) Bundled** — use `bun build --compile` to create a self-contained binary. No runtime dependency.
- **(C) Node-compatible** — transpile to JS, replace bun-specific APIs. Broad reach but high effort.

**Recommendation:** (A) Bun-only for now. Celilo already requires bun everywhere (modules, hooks, scripts). Adding Node compatibility is scope creep. The bin wrapper checks for bun and gives a clear error if missing. Option B (compiled binary) is feasible later but requires solving dynamic hook script loading and drizzle migration embedding.

### 2. What goes in @celilo/cli?

The full CLI is at `apps/celilo/`. It includes:
- `src/cli/` — command routing, interactive prompts
- `src/services/` — deploy, backup, config, module management
- `src/db/` — SQLite via drizzle-orm
- `src/manifest/` — manifest parsing, validation
- `src/module/` — packaging, import, generation
- `src/variables/` — template resolution, derivation
- `drizzle/` — migration files
- `schemas/` — JSON schemas for manifest validation

**All of this ships.** The CLI is a single unit — you can't extract `package` without pulling in manifest validation, variable resolution, etc.

<!-- COMMENT
great
 -->

**files field:**
```json
"files": ["bin/", "src/", "drizzle/", "schemas/"]
```

Tests, test-fixtures, designs, and config files are excluded.

### 3. Dependencies

Current dependencies:
- `@celilo/capabilities` — hook/capability type definitions
- `@clack/prompts` — interactive CLI prompts
- `drizzle-orm` — SQLite ORM
- `ajv` — JSON schema validation
- `tar` — .netapp packaging
- `xxhash-wasm` — file checksums
- `yaml` — YAML parsing
- `zod` — runtime validation
- `@aws-sdk/client-s3` — backup storage (optional)

**Concern:** `@celilo/capabilities` is currently a workspace dependency (`workspace:*`). For npm publishing, this must be a real version (`^0.1.1`). Both packages must be published in sync when breaking changes occur.

**Concern:** `better-sqlite3` / bun's built-in SQLite — bun provides SQLite natively (`bun:sqlite`). This works when installed from npm as long as the consumer runs with bun. No native compilation needed.

### 4. Management Docker image

**Current:** Mounts `/celilo` from host → has full CLI source + node_modules.

**Proposed:** Install `@celilo/cli` from npm at Docker build time.

<!-- COMMENT
sounds good
 -->

```dockerfile
FROM oven/bun:latest
RUN bun add -g @celilo/cli@0.1.0
# ... rest of setup
WORKDIR /root
CMD ["/startup.sh"]
```

**Trade-off:** The CLI version is pinned at image build time. When `@celilo/cli` gets a new release, the Docker image must be rebuilt. This is fine for e2e tests (images are rebuilt frequently) but means the `@celilo/e2e` package version and `@celilo/cli` version need to stay compatible.

<!-- COMMENT
great.
 -->

**Alternative:** Install at container startup instead of build time:
```dockerfile
CMD bun add -g @celilo/cli && /startup.sh
```
This always gets the latest but adds ~10s to container startup and requires npm access from inside Docker (through the simulated internet — which is the problem we're trying to avoid).

<!-- COMMENT
no thanks
 -->

**Recommendation:** Install at build time. Pin the CLI version in the Dockerfile. When `@celilo/e2e` is released, its Docker image pins the compatible `@celilo/cli` version.

### 5. How @celilo/e2e builds .netapp packages

**Current flow (broken):**
```
test calls celilo package ./app → needs infra repo CLI
```

**Proposed flow:**
```
test calls @celilo/e2e's buildNetapp(sourceDir) →
  runs `celilo package` inside the management Docker container →
  container has @celilo/cli pre-installed →
  .netapp file is written to a mounted output directory
```

Or simpler — the test's host machine has `@celilo/cli` installed as a devDependency:
```
test calls execSync('bunx celilo package ./app --output ./app.netapp') →
  uses locally-installed @celilo/cli →
  .netapp file created on host →
  mounted into Docker for import
```

**Recommendation:** Both paths should work. `@celilo/e2e` exposes a `buildNetapp(sourceDir, outputPath)` helper that:
1. Tries `bunx celilo package` on the host (fast, no Docker needed)
2. Falls back to running inside the management container if host CLI isn't available

### 6. Version synchronization

Three packages must stay compatible:
- `@celilo/cli` — the CLI
- `@celilo/capabilities` — shared types for hooks/capabilities
- `@celilo/e2e` — test infrastructure (Docker image pins CLI version)

**Strategy:** All three use the same major version. A breaking change in any package bumps the major version across all three. Minor/patch versions can differ.

### 7. The .celilo() method

Currently `network().celilo('/path/to/infra')` tells the e2e framework where to mount the CLI source. With the CLI pre-installed in Docker, this method is no longer needed for the default case.

**Keep it** as an optional override for development — when working on the CLI itself, you want to test against local source, not the npm-published version. But it should NOT be required.

## Implementation Plan

### Phase 1: Publish @celilo/cli

1. Add `bin/celilo` wrapper script (checks for bun, runs src/cli/index.ts)
2. Add `files` and `bin` fields to package.json
3. Change `@celilo/capabilities` from `workspace:*` to `^0.1.1`
4. Test: `npm pack`, install in a temp dir, run `celilo --help`
5. Publish to npm

### Phase 2: Update management Docker image

1. Update `Dockerfile.management` to `RUN bun add -g @celilo/cli`
2. Remove the `/celilo` volume mount from compose generator (make it optional)
3. Update WORKDIR to wherever the global install lands
4. Test: run `celilo --help` inside container

### Phase 3: Add buildNetapp to @celilo/e2e

1. Add `buildNetapp(sourceDir, outputPath)` function
2. Uses `bunx celilo package` on host
3. Falls back to Docker exec if host CLI unavailable
4. Update lunacycle test to use `buildNetapp()` instead of manual execSync

### Phase 4: Remove .celilo() requirement

1. Make `.celilo()` optional (defaults to using pre-installed CLI in Docker)
2. Keep it as override for CLI development
3. Update compose generator to skip `/celilo` mount when not set
4. Republish `@celilo/e2e`

## Resolved Questions

1. **Version-lock @celilo/cli in Docker image?** Yes. Pin the version. Rebuild the image with each @celilo/e2e release. Version skew is worse than a rebuild.

2. **Global install vs local?** Global (`bun add -g`) — the container is single-purpose, `celilo` should be on PATH.

3. **Should `celilo package` work without a database?** Yes — stateless commands (package, help, version) should skip DB initialization. This is an incremental improvement to the CLI, not a blocker for publishing.
