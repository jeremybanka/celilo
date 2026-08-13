# Integration Tests

This directory contains integration tests for Celilo, run via `bun test` (Bun's built-in test runner). These tests validate end-to-end functionality including module lifecycle, system configuration, packaging, and CLI commands.

## Where these run in CI

Until celilo#703 the answer was **nowhere** — no workflow named `test-integration/`, so every gate here was decoration. Now:

| workflow | when | what |
|---|---|---|
| `ci.yml`, step *Integration tests* | every PR | every directory **except** `slow/` (~4.5 min) |
| `integration-nightly.yml` | 04:00 UTC nightly | the whole tree, `slow/` included |

`slow/` holds the suites whose runtime would make the PR gate the thing people
switch off — currently one file at 182s, as much as the other 42 combined.

Two rules follow from that, both enforced by
`packages/e2e/tests/gates-cover-every-integration-suite.test.ts`:

- **A new directory must be added to `ci.yml`'s list.** The nightly sweeps
  `test-integration/` wholesale, so a suite left off the PR gate still *runs* —
  which is why the gate checks the PR list specifically. To keep one off it,
  add an entry to that test's `NIGHTLY_ONLY` map naming the workflow that owns
  it, so "we forgot" and "we decided" don't look the same.
- **Needs a tool the runner may lack?** Guard it with
  `skipIntegration({ tools: ['terraform'] })` from `src/test-utils/integration-guard.ts`
  rather than dropping the directory from the list. A named skip says which tool
  was missing; a path exclusion says nothing and is never revisited.

## Running Tests

### All Integration Tests

```bash
# From celilo/backend directory
bun run test:integration
```

Runs all integration tests in `test-integration/**/*.test.ts`.

### Watch Mode

```bash
bun run test:integration:watch
```

Runs tests in watch mode, re-running when files change.

### Filtered Test Runs

```bash
# Run only system tests
bun run test:integration:system

# Run only module tests
bun run test:integration:module

# Run tests matching a pattern
bun run test:integration:grep "packaging"
```

### Run Specific Test File

```bash
bun test test-integration/module/packaging.test.ts

# Run single test by name
bun test test-integration -t "builds .netapp package"
```

## Test Structure

```
test-integration/
├── README.md              # This file
├── setup.ts              # Global test setup (beforeAll/afterAll)
├── system/               # System configuration tests
│   └── config.test.ts
└── module/               # Module lifecycle tests
    ├── artifact-test.test.ts
    ├── generation.test.ts
    ├── packaging.test.ts
    └── path-handling.test.ts
```

### Test Organization

Tests are organized by feature area:

- **system/** - System-wide configuration and secrets
- **module/** - Module import, configuration, generation, packaging, removal

Each test file focuses on a specific aspect:

- `config.test.ts` - System config set/get, validation
- `artifact-test.test.ts` - Basic module workflow (import, configure, remove)
- `generation.test.ts` - Template generation error handling
- `packaging.test.ts` - .netapp package build, import, integrity auditing
- `path-handling.test.ts` - Paths with spaces, shell escaping

## Writing Tests

### Phase 5: Persistent Process + Fixtures (Recommended)

**Use fixtures with persistent CLI process** for the best test experience:

```typescript
import { describe, test, expect, beforeAll, afterAll } from 'bun:test';
import { homebridgeModule, type HomebridgeModuleFixture } from '../../src/test-utils/module-fixtures';

describe('My Feature', () => {
  let fixture: HomebridgeModuleFixture;

  beforeAll(async () => {
    fixture = await homebridgeModule({
      generated: true,              // Auto-generate terraform/ansible
      withSystemConfig: true,        // Set up system config
      withMockInfrastructure: true,  // Mock container services

      // Customize as needed:
      hostname: 'iot',
      containerIp: '192.168.0.110/24',
      vlan: 192,
    });
  }, 60000); // First-time setup timeout

  afterAll(async () => {
    await fixture.cleanup();
  });

  test('my test', async () => {
    // Use persistent CLI process - NO spawning!
    const result = await fixture.cli.run('module status homebridge');
    result.expectSuccess();
    expect(result.stdout).toContain('homebridge');
  });
});
```

**What fixtures provide:**
- `fixture.cli` - Persistent CLI process (no spawning)
- `fixture.moduleId` - Module ID
- `fixture.config` - Module configuration
- `fixture.context.dataDir` - Test data directory
- `fixture.context.dbPath` - Test database path
- `fixture.cleanup()` - Cleanup function

**Benefits:**
- ✅ 95% faster setup (1-2s vs 30-60s)
- ✅ Zero SIGTERM timeouts (persistent process)
- ✅ 92% less boilerplate (fixtures handle setup)
- ✅ No process spawning overhead

**Important:** Always wrap CLI calls correctly:
```typescript
// ❌ WRONG - expectSuccess() doesn't exist on Promise
await fixture.cli.run('command').expectSuccess();

// ✅ CORRECT - await first, then call method
const result = await fixture.cli.run('command');
result.expectSuccess();
```

### Legacy: Direct Setup (Not Recommended)

For tests that don't fit fixtures, use direct setup:

```typescript
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import {
  setupIntegrationTest,
  type IntegrationTestContext,
} from '../../src/test-utils/integration';

describe('My Feature', () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test('my test', () => {
    // Legacy runCli spawns process per command (slow)
    const { runCli } = require('../../src/test-utils/cli');
    const output = runCli(ctx.cli, 'system config get');
    expect(output).toContain('...');
  });
});
```

**What `setupIntegrationTest()` provides:**
- `ctx.dbPath` - Path to isolated test database
- `ctx.dataDir` - Path to isolated data directory
- `ctx.cli` - CLI command prefix with environment variables
- `ctx.cleanup()` - Unified cleanup (closes DB, removes temp directories)

### Test Utilities

Located in `src/test-utils/`:

**module-fixtures.ts** (Phase 5 - Recommended)
- `homebridgeModule(options)` - Homebridge module with full setup
- `caddyModule(options)` - Caddy module with dns-external dependency
- `dnsExternalModule(options)` - DNS external module
- `multiModule(options)` - Multiple modules with dependency resolution

**Fixture Options:**
```typescript
{
  generated: true,              // Run module generate
  withSystemConfig: true,        // Set up system config (DNS, Proxmox, etc.)
  withMockInfrastructure: true,  // Mock container services in DB

  // Module-specific options:
  hostname: 'iot',
  containerIp: '192.168.0.110/24',
  gateway: '192.168.0.254',
  vlan: 192,
  cores: 1,
  memory: 1024,
  // ... see module-fixtures.ts for all options
}
```

**cli-context.ts** (Phase 5 - Persistent Process)
- `CLIContext.create()` - Create persistent CLI process
- `cli.run(command)` - Execute command via persistent process
- `cli.dispose()` - Clean up persistent process

**cli-result.ts** (Phase 5 - Fluent Assertions)
- `result.expectSuccess()` - Assert exit code 0
- `result.expectFailure()` - Assert non-zero exit code
- `result.stdout` - Standard output
- `result.stderr` - Standard error

**integration.ts** (Legacy - Direct setup)
- `setupIntegrationTest()` - Unified setup: database, data directory, CLI, cleanup
  - Returns `IntegrationTestContext` with all necessary test context

**cli.ts** (Legacy - Process spawning)
- `runCli(cli, command)` - Execute CLI command, return output
  - **IMPORTANT**: stdin is disconnected (`stdio: ['ignore', 'pipe', 'pipe']`)
  - Any attempt by CLI to read user input will immediately fail
  - Prevents tests from hanging on interactive prompts
  - Use `--auto-generate-secrets` flag when importing modules with capability secrets
- `runCliExpectingFailure(cli, command)` - Execute expecting failure, return stderr

**database.ts** (Low-level database utilities)
- `setupTestDatabase()` - In-memory database with migrations
- `setupTestDatabaseFile()` - File-based database with cleanup
- `cleanupTestDatabase()` - Close database connection

**filesystem.ts**
- `createTempDirectory()` - Create temporary directory
- `removeTempDirectory()` - Remove directory with retry logic
- `copyFixture()` - Copy test fixture to destination

**modules.ts**
- `importTestModule()` - Import module with optional config
- `removeTestModule()` - Remove module and verify cleanup

**fixtures.ts**
- `loadTestValues()` - Load test-values.yml
- `getModuleTestValues()` - Get module-specific test values
- `getSystemTestValues()` - Get system config test values

### Testing Patterns

#### CLI Command Testing (Phase 5 - Persistent Process)

Use persistent CLI process with fixtures:

```typescript
test('configures module', async () => {
  const result = await fixture.cli.run('module config set homebridge cores 2');
  result.expectSuccess();
  expect(result.stdout).toContain('Successfully set');
});
```

**Benefits:**
- No process spawning (95% faster setup)
- Persistent DB connections (no timeouts)
- Fluent assertion API
- 92% less boilerplate

**Running multiple commands:**
```typescript
test('full workflow', async () => {
  (await fixture.cli.run('module config set homebridge cores 2')).expectSuccess();
  (await fixture.cli.run('module config set homebridge memory 2048')).expectSuccess();
  (await fixture.cli.run('module generate homebridge')).expectSuccess();
});
```

**Testing generated files:**
```typescript
test('generates terraform', async () => {
  const terraformPath = join(
    fixture.context.dataDir,
    'modules',
    fixture.moduleId,
    'generated',
    'terraform',
    'main.tf'
  );
  const content = await readFile(terraformPath, 'utf-8');
  expect(content).toContain('resource "proxmox_lxc"');
});
```

#### CLI Command Testing (Legacy - Process Spawning)

Use `runCli()` helper for legacy tests:

```typescript
test('sets system config', () => {
  const output = runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
  expect(output).toContain('Successfully set');
});
```

**Benefits:**
- stdin disconnected (`stdio: ['ignore', 'pipe', 'pipe']`) - prevents hanging on interactive prompts
- stdout/stderr captured for assertions
- Consistent error handling

**Important**: If CLI tries to read from stdin (e.g., prompting for secrets), the read will immediately fail instead of hanging. Use flags like `--auto-generate-secrets` to avoid interactive prompts:

```typescript
// Will fail if CLI tries to prompt for capability secrets
runCli(ctx.cli, `module import ${modulePath} --auto-generate-secrets`);
```

#### Error Testing

Use `expect().toThrow()` for expected failures:

```typescript
test('fails for invalid config', () => {
  expect(() => {
    runCli(ctx.cli, 'system config set invalid.key value');
  }).toThrow();
});
```

#### Checking Error Messages

Use `runCliExpectingFailure()` to capture stderr:

```typescript
test('shows helpful error', () => {
  const stderr = runCliExpectingFailure(ctx.cli, 'module generate non-existent');
  expect(stderr).toContain('Module not found');
});
```

#### File Existence

Use Node.js filesystem functions:

```typescript
import { existsSync } from 'node:fs';

test('creates output file', () => {
  execSync(`${cli} package ${modulePath} --output ${outputPath}`, {
    stdio: 'pipe',
  });

  expect(existsSync(outputPath)).toBe(true);
});
```

### Database Testing

For tests that need direct database access:

```typescript
import { setupTestDatabaseFile } from '../../src/test-utils/database';
import { eq } from 'drizzle-orm';
import { modules } from '../../src/db/schema';

test('stores module correctly', async () => {
  const { db, cleanup } = await setupTestDatabaseFile();

  // Perform operations
  await db.insert(modules).values({ id: 'test', name: 'Test Module' });

  // Query database
  const result = await db
    .select()
    .from(modules)
    .where(eq(modules.id, 'test'));

  expect(result).toHaveLength(1);
  expect(result[0].name).toBe('Test Module');

  await cleanup();
});
```

**IMPORTANT:** Always use Drizzle operator functions in where clauses:

```typescript
// ❌ WRONG (silently returns all rows)
.where(modules.id === 'test')

// ✅ CORRECT (properly filters)
.where(eq(modules.id, 'test'))
```

See CLAUDE.md "Drizzle ORM Query Conventions" for details.

## Test Configuration

### bun:test Config

Tests run via `bun test` (Bun's built-in test runner). Vitest was removed
in favor of bun:test in 2026-04 (see KNOWN_TEST_FAILURES.md "Recently
Resolved" for the migration history). No separate config file is needed —
bun reads `tsconfig.json` paths natively.

- **Timeout:** 60 seconds per test, set via `--timeout 60000` in
  `package.json` scripts. Use `bun test --timeout <ms>` to override locally.
- **Isolation:** bun:test runs all tests in a single process. No worker
  pool, no fork recycling. Tests must clean up their own state in
  `afterEach`/`afterAll`. The `setupIntegrationTest()` helper handles
  database isolation correctly; for any other module-level state your test
  touches (env vars, module singletons, file system), reset it explicitly.
- **Runtime:** Bun (native TypeScript, no transformer step).

### Test Fixtures

Test fixtures are in `test-fixtures/`:

```
test-fixtures/
├── modules/
│   └── artifact-test/        # Simple module for testing
├── paths-with-spaces/
│   └── test module/          # Tests path handling
└── test-values.yml           # Canonical test configuration
```

## Performance

Current performance (142 tests) - Phase 5:

- **Duration:** ~112 seconds
- **Parallel execution:** 4 tests at a time
- **Per-test average:** ~0.8 seconds
- **Improvement:** 40% faster than Phase 3 while running 3x more tests

Performance by test type:

- **Fixture-based (Phase 5):** 1-2s setup, instant commands
- **Legacy spawning:** 5-10s per test (process overhead)
- **Module packaging:** ~10s (build artifacts)
- **Integrity auditing:** ~8s (file tampering)

**Phase 5 Performance Improvements:**

| Metric | Before | After | Improvement |
|--------|--------|-------|-------------|
| Setup time | 30-60s | 1-2s | 95% faster |
| Tests passing | 116 | 142 | +26 tests |
| Total duration | 150s | 112s | 40% faster |
| Process spawning | 50+ per test | 1 persistent | 98% reduction |

**Note:** The 112-second runtime includes proper isolation (fresh DB + temp dir per test) AND persistent process benefits. This is significantly better than the Phase 3 approach while maintaining full isolation.

## Common Issues

### Test Timeouts

If tests exceed 60 seconds:

1. Check for hanging CLI commands
2. Verify cleanup functions are called
3. Use `runCli()` helper (automatically sets `stdio: 'pipe'`)

### Database Locking

If you get "database is locked" errors:

1. Ensure `cleanup()` is called in `afterEach`
2. Use unique temporary directories per test
3. Verify no tests share database paths

### Path with Spaces

Always quote paths in shell commands:

```typescript
// ✅ CORRECT
execSync(`${cli} module import "${pathWithSpaces}"`, { stdio: 'pipe' });

// ❌ WRONG (fails on spaces)
execSync(`${cli} module import ${pathWithSpaces}`, { stdio: 'pipe' });
```

### Timestamp Columns

Use `new Date()` for timestamp columns, not `Date.now()`:

```typescript
// ✅ CORRECT
await db.insert(table).values({
  createdAt: new Date(),
});

// ❌ WRONG (type error)
await db.insert(table).values({
  createdAt: Date.now(),
});
```

**Why:** Drizzle's TypeScript schema expects `Date` objects for timestamp columns, not numbers.
- `Date.now()` returns `number` (milliseconds since epoch)
- `new Date()` returns `Date` object

The schema defines timestamps like: `createdAt: integer('created_at').notNull().$defaultFn(() => new Date())`

Using `Date.now()` will cause a TypeScript type error.

## Coverage

Current test coverage: **142 tests passing (100%)**

### System Configuration (13 tests)
- ✅ Config set/get operations
- ✅ Nested config values
- ✅ System secrets
- ✅ Validation errors

### Module Lifecycle (8 tests)
- ✅ Import/remove workflow
- ✅ List modules
- ✅ Configuration set/get
- ✅ Validation errors

### Module Packaging (15 tests)
- ✅ Build .netapp packages
- ✅ Import from packages
- ✅ Build artifacts inclusion
- ✅ Checksum generation
- ✅ Integrity auditing (clean, modified, missing, extra files)
- ✅ Build artifacts integrity

### Path Handling (8 tests)
- ✅ Import from paths with spaces
- ✅ Configuration with spaces
- ✅ Packaging with spaces
- ✅ Re-import from package

### Module Generation (3 tests)
- ✅ Error handling for missing templates
- ✅ Error handling for missing config
- ✅ Error handling for non-existent modules

### Homebridge Generation (16 tests) - Phase 5 ✅
- ✅ Full generation workflow (terraform + ansible)
- ✅ Generated file structure validation
- ✅ Terraform syntax validation
- ✅ Ansible syntax validation
- ✅ Value extraction and verification
- ✅ Golden file comparison

### Ansible Validation (4 tests) - Phase 5 ✅
- ✅ Ansible-lint validation
- ✅ Playbook syntax checking
- ✅ Inventory parsing
- ✅ DMZ zone configuration

### Values Extraction (3 tests) - Phase 5 ✅
- ✅ Terraform values extraction
- ✅ Ansible values extraction
- ✅ Comprehensive value comparison

### Golden File Testing (2 tests) - Phase 5 ✅
- ✅ Generated output matches reference
- ✅ Terraform validation (init + validate)

### Machine Pool & Services (70+ tests) - Phase 4 ✅
- ✅ Machine pool management
- ✅ Container service configuration
- ✅ Infrastructure selection
- ✅ Zone detection and policies

### Phase 5 Migration Complete ✅

All 5 previously skipped test files migrated to persistent process with fixtures:
- `homebridge-generation.test.ts` (8 tests)
- `homebridge-generation-new.test.ts` (8 tests)
- `ansible/validation.test.ts` (4 tests)
- `values/extraction.test.ts` (3 tests)
- `golden/comparison.test.ts` (2 tests)

**Results:**
- 142/142 tests passing (100%)
- 325 lines of code eliminated (92% reduction)
- 0 SIGTERM timeouts
- 40% faster execution
- Golden files updated with improved generation

See `PHASE5_COMPLETE.md` for full details.


## Debugging Tests

### Run with Verbose Output

```bash
# Show test output (bun:test prints test names by default)
bun test test-integration

# Show CLI command output (remove stdio: 'pipe')
# In test file, temporarily change:
execSync(`${cli} ...`, { stdio: 'inherit' });
```

### Run Single Test

```bash
# Run one test file
bun test test-integration/system/config.test.ts

# Run one test by name
bun test test-integration -t "sets system config"
```

### Inspect Test Database

```bash
# In test, add console.log to see database path
console.log('Database:', dbPath);

# Then inspect in another terminal
sqlite3 /tmp/celilo-test-<timestamp>/test.db
```

### Keep Test Artifacts

```bash
# Comment out cleanup in afterEach to inspect output
afterEach(async () => {
  // await cleanup(); // Comment out to keep files
});
```

## Migration from Old Test Suite

The old test suite (`test-integration.ts`) used a custom test runner. The new suite uses Vitest with proper isolation and parallel execution.

**Key differences:**

- **Isolation:** Each test gets fresh database and data directory
- **Parallel:** Tests run concurrently (4 at a time)
- **Cleanup:** Automatic cleanup with beforeEach/afterEach
- **Persistent Process:** No process spawning overhead (Phase 5)
- **Fixtures:** 92% less boilerplate (Phase 5)
- **Reliability:** No test cross-contamination, no SIGTERM timeouts

**Migration Timeline:**

| Phase | Tests | Duration | Approach |
|-------|-------|----------|----------|
| Old suite | 250 | 10-15s | Shared DB, spawning |
| Phase 1-3 | 47 | 75s | Isolated, spawning |
| Phase 4 | 117 | 150s | Machine/service tests |
| Phase 5 ✅ | 142 | 112s | Persistent process + fixtures |

**Phase 5 Achievements:**
- ✅ Migrated all 5 skipped test files (25 tests)
- ✅ Eliminated 325 lines of boilerplate (92% reduction)
- ✅ Zero SIGTERM timeouts (persistent process)
- ✅ 40% performance improvement
- ✅ 100% test pass rate (142/142)

**Migration Pattern Established:**

Before (spawning):
```typescript
beforeAll(async () => {
  ctx = await setupIntegrationTest();
  // 35+ runCli() commands...
  runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
  runCli(ctx.cli, 'module import ./test-fixtures/modules/homebridge');
  // ...
});
```

After (fixtures):
```typescript
beforeAll(async () => {
  fixture = await homebridgeModule({
    generated: true,
    withSystemConfig: true,
    withMockInfrastructure: true,
  });
}, 60000);
```

See `PHASE5_COMPLETE.md` for complete migration guide and patterns.