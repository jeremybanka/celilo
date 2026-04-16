# Design: Persistent E2E Test Networks

## Context

E2E tests have a long setup tail. For lunacycle:
- Build .netapp: ~15s
- Shared infra startup: ~30s
- Per-test containers + target machines: ~60s
- Deploy prerequisites (caddy, authentik): ~4-5 minutes
- Deploy lunacycle: ~30s
- Assertions: ~10s

When iterating on the lunacycle deploy logic, you pay the full 7 minutes just to get to the part you're debugging. This kills the iteration loop.

**Goal:** After a successful prerequisite deploy, keep the network running. Subsequent test runs reconnect to the existing network and skip straight to the part being tested.

## Design

### User-facing API

**On the test side**, nothing changes. The test is still the canonical description of what's being tested — `beforeAll` sets up infrastructure, the last `test()` verifies the module.

**On the runner side**, new flags:

```bash
./e2e/bin/e2e-run deploy              # normal run: setup + test + teardown
./e2e/bin/e2e-run --keep deploy       # setup + test, DO NOT teardown
./e2e/bin/e2e-run --reuse deploy      # connect to existing network, skip setup
./e2e/bin/e2e-down                    # tear down the persistent network
```

Typical iteration flow:
1. `e2e-run --keep deploy` — full setup + test. If test passes, network stays.
2. Edit test assertions or module code.
3. `e2e-run --reuse deploy` — skips stage 1, re-runs module deploy + verify.
4. Repeat step 2-3 until happy.
5. `e2e-down` — clean up.

### How reuse works

When `--keep` is passed, the runner saves the Docker project name and test config to `.e2e-persistent.json`:
```json
{
  "projectName": "celilo-e2e-1776315713471",
  "testFile": "e2e/tests/deploy.test.ts",
  "createdAt": "2026-04-15T23:30:00Z",
  "stagesDone": ["start network", "deploy prerequisites"]
}
```

When `--reuse` is passed:
1. Read `.e2e-persistent.json`, verify containers still running.
2. Set env var `CELILO_E2E_REUSE=1` before spawning bun test.
3. The test's `beforeAll` / early stages detect this env var and skip their work, instead reconnecting to the existing network.

### The reconnect API

`network().start()` creates a fresh network. For reuse, we need to reconnect to an existing one:

```typescript
// In @celilo/e2e:
export function reconnectNetwork(projectName: string): NetworkHandle {
  // Returns a handle that points to the existing Docker project.
  // All the celilo() / exec() / dig() / stop() methods work the same.
}

// In the test:
beforeAll(async () => {
  if (process.env.CELILO_E2E_REUSE) {
    const project = process.env.CELILO_E2E_PROJECT;
    net = reconnectNetwork(project);
    return;  // skip all the deploy setup
  }
  // Normal setup flow
  net = await network().dmz(...).start();
  await net.celilo('module deploy ...');
});
```

This is the explicit-opt-in version. The test decides what to skip on reuse.

### Stage-level granularity

For tests with multiple `test()` stages, the ideal is: each stage marks itself "done" after completing. On reuse, only un-done stages run.

```typescript
describe('deploy', () => {
  let net: NetworkHandle;

  test('start network', async () => {
    if (await net?.wasDoneLastRun('start network')) return;
    net = await network()...start();
    await net.markStageDone('start network');
  });

  test('deploy prerequisites', async () => {
    if (await net.wasDoneLastRun('deploy prerequisites')) return;
    await net.celilo('module deploy caddy');
    await net.celilo('module deploy authentik');
    await net.markStageDone('deploy prerequisites');
  });

  test('deploy lunacycle', async () => {
    // This one always runs — it's what we're testing
    await net.celilo('module deploy lunacycle');
    expect(...);
  });
});
```

`wasDoneLastRun()` checks a marker file inside the management container. `markStageDone()` writes the marker. On `--reuse`, the stages that are marked done are effectively no-ops.

### What about code changes?

If the module code changes between iterations, the module source in the .netapp / mounted directory updates. `module deploy` re-runs Ansible which is idempotent. So:

- **Ansible/deploy script changes** → just re-run `module deploy` in the test body
- **Build script changes (.netapp contents)** → rebuild .netapp before reuse, import it again via `module import --force`
- **Prerequisite module changes (caddy, authentik)** → can't use reuse; needs full rebuild

### Detecting stale state

`--reuse` should fail gracefully if:
- `.e2e-persistent.json` doesn't exist → tell user to run `--keep` first
- Containers from the persistent project are gone (OOM, system restart) → tell user, clean up the stale marker file
- The test file has changed structure → the reuse strategy might skip wrong things. Low-priority check: hash the test file and reject if changed.

### Teardown behavior

- **Normal run** (`e2e-run deploy`): runs `net.stop()` in afterAll, tears everything down.
- **--keep**: `net.stop()` is a no-op. Runner writes `.e2e-persistent.json`.
- **--reuse**: `net.stop()` is a no-op (still keeping).
- **e2e-down**: explicit teardown. Reads `.e2e-persistent.json`, runs `docker compose down`, deletes the marker.

## Implementation Plan

### Phase 1: Minimal `--keep` flag

1. Runner accepts `--keep`
2. When set, writes `.e2e-persistent.json` with project name after each test
3. Modifies `net.stop()` to be a no-op when a global flag is set (via env var)
4. Add `e2e-down` script that reads marker and tears down

### Phase 2: `--reuse` with explicit reconnect

1. Add `reconnectNetwork(projectName)` to `@celilo/e2e`
2. Runner accepts `--reuse`, sets `CELILO_E2E_REUSE=1` and `CELILO_E2E_PROJECT=<name>` env vars
3. Tests manually check env vars and skip beforeAll setup

### Phase 3: Stage-level markers (optional)

1. `net.markStageDone(name)` and `net.wasDoneLastRun(name)` helpers
2. Uses marker files in `/tmp` of the management container

## Open Questions

1. **Should `--keep` be implicit on test pass?** I.e., keep the network by default when tests pass, tear down on fail? Might be confusing — user would expect teardown and get surprised by stale containers.

2. **Should `--reuse` work without `--keep` preceding it?** If user runs `--reuse` but no persistent network exists, should it fall back to fresh setup? Or error?

3. **How do we handle the shared infra?** It's already persistent between tests (by design). No changes needed — `--keep` just adds persistence to the per-test project too.
