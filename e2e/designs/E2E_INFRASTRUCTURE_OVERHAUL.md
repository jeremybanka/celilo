# Design: E2E Test Infrastructure Overhaul

## Context

The e2e test suite has 14 tests. After the celilo rename, 9 pass and 5 fail.
But the experience of getting there was terrible: multiple colima crashes,
Docker I/O errors, network overlap collisions, vitest timeouts, and a
2-minute-per-discovery feedback loop for missing config values. The test
infrastructure needs a ground-up overhaul to be delightful, bulletproof,
and maximally informative.

## Goals

1. **Maximally stable** — a passing test always passes, a failing test
   fails with a clear diagnostic, infrastructure issues never look like
   test failures.
2. **Individually runnable** — any single test runs cleanly without
   prerequisites or leftovers from other tests.
3. **Rich logging** — every test run produces detailed, structured output
   that makes failure diagnosis fast. No more grepping through 500 lines
   of SSH warnings.
4. **Acceptable speed** — full suite may take 20+ minutes, that's fine.
   Individual tests should take 2-5 minutes. Cold-start tax should be
   a one-time cost, not per-test.

## Problems and Solutions

### 1. Docker cleanup: auto-prune on every run

**Problem:** Crashed tests leave networks and containers behind. The next
test gets `Pool overlaps with other one on this address space` and fails
before even starting.

**Solution:** Every test's `beforeAll` (or a global setup hook) runs
aggressive cleanup before building:

```typescript
async function cleanupStaleResources() {
  // Kill all celilo-e2e containers
  execSync('docker ps -q --filter "name=celilo-e2e" | xargs -r docker rm -f', { stdio: 'pipe' });
  // Remove all celilo-e2e networks
  execSync('docker network ls --filter "name=celilo-e2e" -q | xargs -r docker network rm', { stdio: 'pipe' });
  // Prune any dangling resources
  execSync('docker system prune -f --volumes', { stdio: 'pipe' });
}
```

This runs at the START of each test, not the end. If a previous test
crashed and left garbage, the next test cleans it up before starting.
This makes the system self-healing.

### 2. Docker image caching: pre-build phase

**Problem:** On a fresh colima (or after cache invalidation), every test
rebuilds every image from scratch. apt installs, bun downloads, etc.
A single test's build phase takes 2-3 minutes.

**Solution:** Split the test lifecycle into two phases:

**Phase 1: `e2e-build`** — runs once, builds and tags all images:
```bash
#!/bin/bash
# e2e/bin/e2e-build
docker compose -f docker-compose.test.yml build
docker tag celilo-e2e-management:latest celilo-e2e/management:cache
docker tag celilo-e2e-fw-main:latest celilo-e2e/fw-main:cache
# ... etc for all images
```

**Phase 2: `e2e-run`** — runs the tests, using cached images.

The `docker-compose.test.yml` references cached images when they exist,
falls back to building when they don't. This means:
- First run: full build (~5 min), then tests
- Subsequent runs: images already cached (~5 sec to start)
- After `colima delete`: run `e2e-build` once, then tests are fast again

Optionally: save images to a tarball (`docker save`) so they survive
colima restarts without rebuilding.

### 3. Shared infrastructure containers

**Problem:** Every test builds and starts the SAME infrastructure: DNS
hierarchy (root-dns, tld-dns, comcast-resolver, namecheap-dns), Pebble
ACME server, apt-cache. These rarely change but add 30+ seconds per
test to start.

**Solution:** Start shared infrastructure ONCE in a global setup, keep
it running across all tests:

```
Global Setup (runs once):
  ├── Start shared infra (DNS, Pebble, apt-cache) on fixed networks
  ├── Verify all shared services are healthy
  └── Export network names for tests to connect to

Per-Test Setup:
  ├── Connect to shared infra networks
  ├── Start test-specific containers (management, firewalls, targets)
  └── Run test

Global Teardown:
  └── Stop shared infra
```

This cuts per-test startup from ~60s to ~15s.

### 4. Pre-flight config validation

**Problem:** Missing configs (primary_domain, admin_email, acme_email,
primary_zone) only surface deep in the deploy pipeline, inside Docker,
after 2+ minutes of setup. Discovery is 2 minutes per missing config.

**Solution:** A `module deploy --preflight` (or `module validate`) command
that checks:
- Every required variable has a value (from config, derivation, or
  capability chain)
- Capability derivation chains resolve to actual values (not
  unresolved templates like `$self:primary_domain`)
- Required capabilities have installed providers
- Infrastructure selection would succeed (machine or service exists
  for the zone)

Run this BEFORE starting Docker infrastructure. In the e2e tests:
```typescript
const preflight = await net.celilo('module deploy caddy --preflight');
if (preflight.exitCode !== 0) {
  throw new Error(`Pre-flight failed:\n${preflight.stderr}`);
}
```

This catches config issues in ~100ms instead of ~120s.

### 5. Migrate vitest → bun:test for e2e

**Problem:** Vitest's worker pool hits `Timeout calling "onTaskUpdate"`
when tests take 5+ minutes. The worker architecture adds complexity
without benefit for sequential e2e tests. We already migrated
unit/integration tests to bun:test.

**Solution:** Migrate `e2e/` from vitest to bun:test. The tests are
already sequential — no parallel execution benefit from vitest's pool.
bun:test runs in-process, no worker IPC, no pool timeouts.

Changes needed:
- Replace `import { describe, it, expect } from 'vitest'` with
  `import { describe, test, expect } from 'bun:test'`
- Replace `it(` with `test(`
- `vitest.config.ts` → `bunfig.toml` or just `bun test` flags
- Remove vitest from e2e/package.json dependencies

### 6. Cleanup on timeout

**Problem:** If a test times out, `afterAll` cleanup doesn't run.
Containers and networks are left behind.

**Solution:** Register cleanup in a way that survives timeouts:

```typescript
// Global process-level cleanup
process.on('SIGTERM', async () => {
  await cleanupAllE2EResources();
  process.exit(1);
});

process.on('beforeExit', async () => {
  await cleanupAllE2EResources();
});
```

And make the aggressive pre-test cleanup (solution #1) the primary
safety net — even if cleanup fails, the NEXT run recovers.

### 7. Custom test runner with rich output

**Problem:** Test output is a wall of SSH warnings, Ansible TASK lines,
and Docker build output. Finding the actual error requires grep-fu.

**Solution:** Build a thin test runner wrapper that:

- Captures all output per test in structured files:
  ```
  e2e/results/<timestamp>/
  ├── summary.json          # { passed: 9, failed: 5, duration: "18m" }
  ├── smoke/
  │   ├── stdout.log
  │   ├── stderr.log
  │   └── result.json       # { status: "pass", duration: "15s" }
  ├── caddy-deploy/
  │   ├── stdout.log
  │   ├── stderr.log
  │   ├── celilo-commands.log  # every celilo command + output
  │   ├── ansible-output.log   # raw Ansible output
  │   └── result.json
  └── ...
  ```
- Prints a clean summary table after the run:
  ```
  E2E Results (18m 34s)
  ✓ smoke                    15s
  ✓ machine-add              18s
  ✓ namecheap-ddns           19s
  ✓ caddy-deploy             85s
  ✓ caddy-custom-hostname    92s
  ✓ caddy-wrong-zone         62s
  ✓ caddy-direct-internet    71s
  ✗ iptables-deploy          TIMEOUT (120s)
    → module deploy iptables: exit 124
    → zones config validation error: "must be array"
  ```
- Filters noise (SSH warnings, Docker build progress) from the
  default view, keeps it in the log files for debugging.

### 8. Lighter-weight simulation

**Problem:** The greenwave router simulator is a bun HTTP server in a
Docker container. It could run in-process. The DNS hierarchy (6+
containers) is complex infrastructure for what's essentially a
key-value lookup.

**Solution (phased):**

**Phase 1:** Move the greenwave and namecheap-ddns simulators out of
Docker and run them as in-process bun servers on the test host.
They're already plain bun/TypeScript. This removes 2 Docker containers
per test.

**Phase 2:** Evaluate whether the DNS hierarchy can be simplified.
The current 4-server chain (root → TLD → namecheap-authoritative →
recursive) is realistic but maybe overkill. A single CoreDNS
container with pre-configured zone files might give 90% of the
test coverage at 25% of the infrastructure cost.

**Phase 3:** Only keep Docker for things that truly need it:
systemd containers (deployment targets), iptables (needs kernel
modules), and the Pebble ACME server (needs its own TLS).

## Implementation Order

| Phase | Effort | Impact |
|---|---|---|
| Pre-flight config validation | Medium | High — catches the #1 time waster |
| Aggressive cleanup in beforeAll | Small | High — eliminates network overlap crashes |
| vitest → bun:test migration | Small | Medium — eliminates worker timeouts |
| Image pre-build phase | Medium | High — eliminates cold-start tax |
| Shared infrastructure containers | Medium | High — cuts per-test startup |
| Rich test output/runner | Medium | High — makes failures fast to diagnose |
| Cleanup on timeout | Small | Medium — prevents resource leaks |
| Lighter-weight simulators | Large | Medium — reduces Docker footprint |

## Open Questions

1. **Should we save Docker images to a tarball for colima restarts?**
   `docker save celilo-e2e/*.tar` → `docker load` after restart.
   Avoids the full rebuild. Worth it if colima restarts are common.

2. **Should the custom test runner be a standalone tool or a wrapper
   around bun:test?** A wrapper (like `e2e/bin/e2e-run`) that calls
   `bun test` per test file and captures output is simpler than a
   full custom runner.

3. **How much of the DNS hierarchy is actually tested?** If only
   caddy-deploy actually exercises the full chain (client →
   recursive → authoritative → DDNS update → re-query), the other
   tests might work with a simpler DNS setup.
