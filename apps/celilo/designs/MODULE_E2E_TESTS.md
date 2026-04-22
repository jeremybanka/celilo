# Module-Owned E2E Tests

## Context

Currently, all e2e tests live in `<repo-root>/e2e/tests/` inside the celilo repo.
Each test hardcodes specific module names in its deploy sequences:

```typescript
// e2e/tests/caddy-direct-internet.test.ts
await net.celilo('module import /celilo/modules/namecheap');
await net.celilo('module import /celilo/modules/iptables');
await net.celilo('module import /celilo/modules/caddy');
await net.celilo('module deploy caddy --no-interactive');
```

The `/celilo` prefix is the Docker mount point — the management container mounts
the repo root at `/celilo`, so `/celilo/modules/caddy` resolves to
`<repo-root>/modules/caddy` inside the container.

Third-party module developers can already write their own e2e tests against the
`@celilo/e2e` infrastructure (see `~/hobby/lunacycle/e2e` for an example). The
problem is not capability — it is separation: these module-specific tests live
in the celilo repo alongside core tests, making it hard to see what belongs to
the system and what belongs to a module.

## Goal

Move module-specific e2e tests into the modules they test. The celilo repo
provides the test runner and network simulation infrastructure only. All
module test logic lives in the module directory.

## Module Structure

All modules must have e2e coverage. Each module adds an `e2e/` directory:

```
modules/caddy/
  manifest.yml
  ansible/
  scripts/
    package.json      ← existing pattern for hook scripts
  e2e/
    package.json      ← same pattern, depends on @celilo/e2e
    caddy-basic.test.ts
    caddy-custom-hostname.test.ts
    caddy-wrong-zone.test.ts
```

The `e2e/package.json` follows the same pattern already established by
`scripts/package.json`:

```json
{
  "name": "caddy-e2e",
  "private": true,
  "dependencies": {
    "@celilo/e2e": "*"
  }
}
```

## Test Files

Tests use the same `@celilo/e2e` API that exists today. No new API is needed.

```typescript
// modules/caddy/e2e/caddy-basic.test.ts
import { afterAll, describe, expect, test } from 'bun:test';
import { network, progress } from '@celilo/e2e';
import type { NetworkHandle } from '@celilo/e2e/types';

describe('caddy basic deployment', () => {
  let net: NetworkHandle;

  afterAll(async () => { await net?.stop(); });

  test('deploys and serves HTTPS on dmz machine', async () => {
    net = await network()
      .topology('default')
      .dmz({ caddy: '10.0.10.10' })
      .start();

    progress('importing modules', 'modules imported');
    await net.celilo('module import public-registry namecheap');
    await net.celilo('module import public-registry iptables');
    await net.celilo('module import public-registry caddy');

    // ... rest of test
  });
});
```

Note: test files within a module may still reference other specific module names
as test dependencies. The P1 principle applies to production celilo code, not to
test code that intentionally exercises a specific module combination.

## Module Import Modes

As part of this work, `celilo module import` gains explicit subcommands to avoid
surprising users about where a module comes from:

```bash
# Import from local filesystem (existing behavior, now explicit)
celilo module import file ./modules/caddy
celilo module import file /path/to/third-party-module

# Import from the public registry at celilo.computer
celilo module import public-registry caddy
celilo module import public-registry namecheap
```

In e2e tests, `public-registry` resolves against the local registry server (see
below) rather than `celilo.computer`. In production it resolves against the real
registry and verifies module signatures.

## Module Registry Server in E2E Infrastructure

To make `celilo module import public-registry <name>` work in e2e tests without
hitting the real internet, the e2e network includes a local registry server
alongside the existing apt mirror and transparent proxy.

The registry runs at `https://celilo.computer` inside the simulated network
(via a DNS override in the e2e environment's internal DNS). By default it serves
all modules found in the local `modules/` directory, pre-packaged as signed
tarballs.

Third-party modules (e.g. lunacycle) can upload their own module to the registry
server before their tests run:

```typescript
// modules in ~/hobby/lunacycle/e2e/lunacycle-basic.test.ts
net = await network().topology('default').start();

// Upload the lunacycle module to the local registry
await net.publishModule('./'); // packages and uploads the current module

// Now importable by name in the test
await net.celilo('module import public-registry lunacycle');
```

`net.publishModule(path)` is a new `NetworkHandle` method that:
1. Packages the module at `path` into a tarball
2. Signs it with the e2e test key
3. Uploads it to the local registry server
4. Makes it available for `celilo module import public-registry <id>`

In production, publishing requires authentication to `celilo.computer` and goes
through a review process (planned — see VISION.md planned platform features).

## Runner Changes

### Invocation

`cele2e run` accepts a module path argument to run that module's e2e tests:

```bash
# Run all e2e tests for caddy (path to module directory)
cele2e run ./modules/caddy

# Run a specific test file by name (no extension needed)
cele2e run ./modules/caddy caddy-basic

# Run all modules in the modules/ directory
cele2e run --all-modules

# Run core celilo tests (no module argument — existing behavior)
cele2e run
```

All module resolution is path-based. There is no resolution by installed module
ID — you don't need to have imported a module to test it.

### Test Resolution

When `cele2e run <path>` is called:

1. Verify `<path>` is a directory containing `manifest.yml`
2. Check for `e2e/` subdirectory — error if absent (all modules must have e2e coverage)
3. Ensure `e2e/node_modules` is up to date (`bun install` in `e2e/`)
4. If manifest declares `e2e.tests`, run those files in order
5. Otherwise glob `e2e/*.test.ts` and run sequentially using the existing pipeline

### Existing `e2e/tests/` Directory

`<repo-root>/e2e/tests/` continues to work during the migration period.
`cele2e run` with no arguments runs tests from `e2e/tests/` as today.

Once all module tests have migrated, the only tests remaining in `e2e/tests/`
will be core celilo tests (e.g. `machine-add`, `smoke`) that test the system
itself rather than any specific module. The directory will shrink but not
disappear entirely.

## Manifest Declaration

The `manifest.yml` may declare e2e test metadata to give the runner better
output, ordering, and ETAs:

```yaml
# manifest.yml
e2e:
  tests:
    - name: basic-deploy
      file: e2e/caddy-basic.test.ts
      estimated_seconds: 180
    - name: custom-hostname
      file: e2e/caddy-custom-hostname.test.ts
      estimated_seconds: 120
```

If absent, the runner discovers tests by globbing `e2e/*.test.ts` and uses
timing history from `.e2e-timing.json` for ETAs.

## Migration Plan

Each existing test in `e2e/tests/` maps to a target module. The
`full-stack-pipeline.test.ts` tests should be audited for redundancy before
migrating — several of its scenarios are likely duplicated in the individual
module tests:

| Current test file | Target | Notes |
|---|---|---|
| `caddy-basic.test.ts` | `modules/caddy/e2e/` | |
| `caddy-custom-hostname.test.ts` | `modules/caddy/e2e/` | |
| `caddy-wrong-zone.test.ts` | `modules/caddy/e2e/` | |
| `caddy-direct-internet.test.ts` | `modules/caddy/e2e/` | |
| `iptables-deploy.test.ts` | `modules/iptables/e2e/` | |
| `greenwave-port-forward.test.ts` | `modules/greenwave/e2e/` | |
| `technitium-pipeline.test.ts` | `modules/technitium/e2e/` | |
| `knot-unbound-dns.test.ts` | `modules/knot-unbound-internal/e2e/` | |
| `namecheap-ddns.test.ts` | `modules/namecheap/e2e/` | |
| `full-stack-pipeline.test.ts` | Split across modules | Audit for redundancy first; start-network step can be dropped; deploy+verify steps belong to their respective modules |
| `machine-add.test.ts` | Stays in `e2e/tests/` | Tests celilo core |
| `smoke.test.ts` | Stays in `e2e/tests/` | Tests celilo core |

Migration should proceed one module at a time: move the test, verify
`cele2e run ./modules/<id>` passes, then remove from `e2e/tests/`.

## Implementation Plan

1. **`celilo module import` subcommands** — add `file` and `public-registry`
   subcommands; keep bare `import <path>` working as an alias for `import file`
   during transition; remove the bare alias as the final cleanup step once all
   tests and documentation have been updated to the explicit form

2. **Registry server in e2e infrastructure** — add a registry container to the
   Docker Compose network; wire DNS to resolve `celilo.computer` to it; implement
   default serving of local `modules/` tarballs

3. **`net.publishModule(path)`** — new `NetworkHandle` method for third-party
   module upload in tests

4. **Runner changes** — add `cele2e run <path>` and `--all-modules` to
   `packages/e2e/src/cli/`; auto-install `e2e/node_modules`

5. **First migration** — move `iptables-deploy.test.ts` into
   `modules/iptables/e2e/` as a proof-of-concept; update it to use
   `module import public-registry`; verify end-to-end

6. **Migrate remaining tests** one module at a time

7. **Remove migrated entries** from `e2e/tests/`
