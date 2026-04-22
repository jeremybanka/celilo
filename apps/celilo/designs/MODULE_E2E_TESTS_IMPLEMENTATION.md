# Implementation Plan: Module-Owned E2E Tests

Design document: `MODULE_E2E_TESTS.md`

## Overview

Six phases, meant to be done in order. Phases 1–4 are infrastructure; phases 5–6
are migration. The first migration (Phase 4) is a proof-of-concept with iptables
that validates the full stack before we migrate everything else.

---

## Phase 1 — `celilo module import` subcommands

**Goal:** Add explicit `file` and `public-registry` subcommands. Keep bare
`import <path>` working as an alias throughout the migration.

### Files to change

- `apps/celilo/src/cli/commands/module-import.ts`
  - Current: `handleModuleImport(args, flags)` reads `args[0]` as a path
  - New: read `args[0]` as subcommand (`file` | `public-registry` | bare-path alias)
  - `file` subcommand: same logic as today, reads `args[1]` as path
  - `public-registry` subcommand: stub that throws "not yet implemented" (real
    implementation comes in Phase 2)

- `apps/celilo/src/cli/completion.ts`
  - Add `file` and `public-registry` as completions for `module import`

- `apps/celilo/src/cli/command-registry.ts`
  - Update help text for `module import` to document both subcommands

- `test-integration/module/import.test.ts` (or equivalent)
  - Add tests for `module import file <path>` producing same result as `module import <path>`
  - Add test for `module import public-registry` returning "not yet implemented"

**Acceptance:** `celilo module import file ./modules/caddy` works identically to
`celilo module import ./modules/caddy`. `bun test` and `bun run test:integration` pass.

---

## Phase 2 — Module Registry Server in E2E Infrastructure

**Goal:** A local registry container runs inside every e2e network, accessible
at `https://celilo.computer` via DNS override. By default it serves all modules
from the local `modules/` directory. Third-party modules can upload their own.

### New files

- `packages/e2e/docker/Dockerfile.registry`
  - Simple HTTPS server (e.g. Caddy or a small Bun script) serving a module
    package index and tarballs
  - Accepts `PUT /upload` for third-party module uploads
  - Uses a self-signed cert trusted by the e2e CA (same pebble CA used for ACME)

- `packages/e2e/src/registry-server.ts`
  - Bun script: on startup, walks `modules/` directory, packages each module
    into a signed tarball, makes them available at `/<module-id>.netapp`
  - Provides an index endpoint: `GET /index.json` → `{ "caddy": "1.2.0", ... }`

### Files to change

- `packages/e2e/src/docker-compose-generator.ts`
  - Add `registry` service to all generated compose files
  - Mount local `modules/` directory into the registry container

- `packages/e2e/config/dns/iamtheinternet.org.zone` (or equivalent)
  - Add `celilo.computer` A record pointing to the registry container IP

- `packages/e2e/src/types.ts`
  - Add `publishModule(localPath: string): Promise<void>` to `NetworkHandle`
    interface

- `packages/e2e/src/container-manager.ts`
  - Implement `publishModule`: packages the module at `localPath`, POSTs tarball
    to the registry's `/upload` endpoint

### `celilo module import public-registry` implementation

- `apps/celilo/src/cli/commands/module-import.ts`
  - Implement `public-registry` subcommand: fetches `https://celilo.computer/<id>.netapp`,
    verifies signature, extracts to data dir, runs existing import logic on result
  - In e2e environment, `celilo.computer` DNS resolves to the local registry

**Acceptance:** `cele2e run` starts successfully with a registry container.
`celilo module import public-registry caddy` inside an e2e network imports the
caddy module. **Requires `cele2e build-infra` after Dockerfile changes.**

---

## Phase 3 — Runner: `cele2e run <path>`

**Goal:** `cele2e run ./modules/caddy` discovers and runs `modules/caddy/e2e/*.test.ts`
using the existing runner pipeline.

### Files to change

- `packages/e2e/src/runner.ts`
  - Currently: always runs from `<testDir>/tests/`
  - New: if a path argument is provided and it contains `manifest.yml`, switch
    to module mode — look for `e2e/` directory at that path, run its tests
  - Auto-run `bun install` in `e2e/` if `node_modules` is missing or stale

- `packages/e2e/src/cli/command-registry.ts` (or `index.ts`)
  - Wire up `cele2e run <path>` and `cele2e run --all-modules`
  - `--all-modules`: glob `modules/*/` in the repo root, run each sequentially

- `packages/e2e/src/cli/completion.ts`
  - Add path completion for `cele2e run`

**Acceptance:** `cele2e run ./modules/iptables` (once Phase 4 exists) runs
iptables e2e tests. `cele2e run` with no args still runs `e2e/tests/` as before.

---

## Phase 4 — First Migration: iptables (proof-of-concept)

**Goal:** Migrate `e2e/tests/iptables-deploy.test.ts` into `modules/iptables/e2e/`
to validate the full stack end-to-end before migrating everything else.

### New files

- `modules/iptables/e2e/package.json`
  ```json
  { "name": "iptables-e2e", "private": true, "dependencies": { "@celilo/e2e": "*" } }
  ```

- `modules/iptables/e2e/iptables-deploy.test.ts`
  - Copy of `e2e/tests/iptables-deploy.test.ts`
  - Update all `module import /celilo/modules/<id>` calls to
    `module import public-registry <id>`

- `modules/iptables/manifest.yml`
  - Add `e2e.tests` section with estimated seconds

### Files to remove

- `e2e/tests/iptables-deploy.test.ts`

**Acceptance:** `cele2e run ./modules/iptables` passes. `cele2e run` (core tests
only) still passes. The iptables module test no longer appears in the core suite.

---

## Phase 5 — Migrate Remaining Module Tests

Migrate one module at a time using the same pattern as Phase 4.
Order chosen to keep the most-used modules (caddy, technitium) toward the end
so regressions are caught early on simpler modules.

| Order | Module | Source test(s) |
|---|---|---|
| 1 | `namecheap` | `namecheap-ddns.test.ts` |
| 2 | `greenwave` | `greenwave-port-forward.test.ts` |
| 3 | `knot-unbound-internal` | `knot-unbound-dns.test.ts` |
| 4 | `technitium` | `technitium-pipeline.test.ts` |
| 5 | `caddy` | `caddy-basic.test.ts`, `caddy-custom-hostname.test.ts`, `caddy-wrong-zone.test.ts`, `caddy-direct-internet.test.ts` |
| 6 | `authentik` | Extract from `full-stack-pipeline.test.ts` (deploy authentik + verify API) |
| 7 | `caddy` (addl) | Extract from `full-stack-pipeline.test.ts` (deploy caddy + verify HTTPS) — audit for redundancy with existing caddy tests first |

The `full-stack-pipeline.test.ts` start-network step (does nothing meaningful)
is dropped. Backup/restore scenarios in `full-stack-pipeline` are extracted into
their respective modules.

**Acceptance for each:** `cele2e run ./modules/<id>` passes before the source
test is removed from `e2e/tests/`.

---

## Phase 6 — Final Cleanup

Once all module tests have migrated:

1. **Remove bare `import` alias** — update `module-import.ts` to require explicit
   `file` or `public-registry` subcommand; update all references in docs,
   integration tests, and any remaining scripts

2. **Verify `e2e/tests/`** contains only core tests: `machine-add.test.ts`,
   `smoke.test.ts` (and any new core tests added during migration)

3. **Update CLAUDE.md** — update the e2e testing section to document the new
   `cele2e run <path>` invocation and the `module import` subcommands

4. **Update MODULE_DEVELOPMENT_GUIDE.md** — document the `e2e/` directory
   requirement and the `manifest.yml` `e2e.tests` section

---

## Cross-cutting Notes

- **`cele2e build-infra` required** after: Dockerfile.registry (new), any changes
  to `docker-compose-generator.ts`, DNS zone files
- **Module `e2e/node_modules/`** should be gitignored — add to root `.gitignore`
  (`modules/*/e2e/node_modules/`)
- Each phase should end with `bun test && bun run test:integration` passing
