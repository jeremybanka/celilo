# Integration Tests

This directory contains integration tests for Conductor, built with Vitest. These tests validate end-to-end functionality including plugin lifecycle, system configuration, packaging, and CLI commands.

## Running Tests

### All Integration Tests

```bash
# From conductor/backend directory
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

# Run only plugin tests
bun run test:integration:plugin

# Run tests matching a pattern
bun run test:integration:grep "packaging"
```

### Run Specific Test File

```bash
# Using vitest directly
bun vitest run test-integration/plugin/packaging.test.ts

# Run single test by name
bun vitest run -t "builds .netapp package"
```

## Test Structure

```
test-integration/
├── README.md              # This file
├── setup.ts              # Global test setup (beforeAll/afterAll)
├── system/               # System configuration tests
│   └── config.test.ts
└── plugin/               # Plugin lifecycle tests
    ├── artifact-test.test.ts
    ├── generation.test.ts
    ├── packaging.test.ts
    └── path-handling.test.ts
```

### Test Organization

Tests are organized by feature area:

- **system/** - System-wide configuration and secrets
- **plugin/** - Plugin import, configuration, generation, packaging, removal

Each test file focuses on a specific aspect:

- `config.test.ts` - System config set/get, validation
- `artifact-test.test.ts` - Basic plugin workflow (import, configure, remove)
- `generation.test.ts` - Template generation error handling
- `packaging.test.ts` - .netapp package build, import, integrity auditing
- `path-handling.test.ts` - Paths with spaces, shell escaping

## Writing Tests

### Test Isolation

Each test suite uses isolated databases and temporary directories. Use the unified `setupIntegrationTest()` helper:

```typescript
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  setupIntegrationTest,
  type IntegrationTestContext,
} from '../../src/test-utils/integration';
import { runCli } from '../../src/test-utils/cli';

describe('My Feature', () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test('my test', () => {
    // Use runCli helper for command execution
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

**integration.ts** (Recommended for most tests)
- `setupIntegrationTest()` - Unified setup: database, data directory, CLI, cleanup
  - Returns `IntegrationTestContext` with all necessary test context

**cli.ts** (CLI execution helpers)
- `runCli(cli, command)` - Execute CLI command, return output
  - **IMPORTANT**: stdin is disconnected (`stdio: ['ignore', 'pipe', 'pipe']`)
  - Any attempt by CLI to read user input will immediately fail
  - Prevents tests from hanging on interactive prompts
  - Use `--auto-generate-secrets` flag when importing plugins with capability secrets
- `runCliExpectingFailure(cli, command)` - Execute expecting failure, return stderr

**database.ts** (Low-level database utilities)
- `setupTestDatabase()` - In-memory database with migrations
- `setupTestDatabaseFile()` - File-based database with cleanup
- `cleanupTestDatabase()` - Close database connection

**filesystem.ts**
- `createTempDirectory()` - Create temporary directory
- `removeTempDirectory()` - Remove directory with retry logic
- `copyFixture()` - Copy test fixture to destination

**plugins.ts**
- `importTestPlugin()` - Import plugin with optional config
- `removeTestPlugin()` - Remove plugin and verify cleanup

**fixtures.ts**
- `loadTestValues()` - Load test-values.yml
- `getPluginTestValues()` - Get plugin-specific test values
- `getSystemTestValues()` - Get system config test values

### Testing Patterns

#### CLI Command Testing

Use `runCli()` helper for clean, consistent command execution:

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
- Cleaner, more readable tests

**Important**: If CLI tries to read from stdin (e.g., prompting for secrets), the read will immediately fail instead of hanging. Use flags like `--auto-generate-secrets` to avoid interactive prompts:

```typescript
// Will fail if CLI tries to prompt for capability secrets
runCli(ctx.cli, `plugin import ${pluginPath} --auto-generate-secrets`);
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
  const stderr = runCliExpectingFailure(ctx.cli, 'plugin generate non-existent');
  expect(stderr).toContain('Plugin not found');
});
```

#### File Existence

Use Node.js filesystem functions:

```typescript
import { existsSync } from 'node:fs';

test('creates output file', () => {
  execSync(`${cli} package ${pluginPath} --output ${outputPath}`, {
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
import { plugins } from '../../src/db/schema';

test('stores plugin correctly', async () => {
  const { db, cleanup } = await setupTestDatabaseFile();

  // Perform operations
  await db.insert(plugins).values({ id: 'test', name: 'Test Plugin' });

  // Query database
  const result = await db
    .select()
    .from(plugins)
    .where(eq(plugins.id, 'test'));

  expect(result).toHaveLength(1);
  expect(result[0].name).toBe('Test Plugin');

  await cleanup();
});
```

**IMPORTANT:** Always use Drizzle operator functions in where clauses:

```typescript
// ❌ WRONG (silently returns all rows)
.where(plugins.id === 'test')

// ✅ CORRECT (properly filters)
.where(eq(plugins.id, 'test'))
```

See CLAUDE.md "Drizzle ORM Query Conventions" for details.

## Test Configuration

### Vitest Config

Configuration in `vitest.config.ts`:

- **Parallel execution:** 4 concurrent tests (pool: 'forks')
- **Timeout:** 60 seconds per test
- **Isolation:** Each test file runs in isolated process
- **Environment:** Node.js

### Test Fixtures

Test fixtures are in `test-fixtures/`:

```
test-fixtures/
├── plugins/
│   └── artifact-test/        # Simple plugin for testing
├── paths-with-spaces/
│   └── test plugin/          # Tests path handling
└── test-values.yml           # Canonical test configuration
```

## Performance

Current performance (47 tests):

- **Duration:** ~75 seconds
- **Parallel execution:** 4 tests at a time
- **Per-test average:** ~1.6 seconds

Slow tests (>5 seconds):

- Plugin packaging with build artifacts (~10s)
- Integrity auditing with file tampering (~8s)
- Path handling with package round-trips (~6s)

**Note:** These are acceptable for the fast suite. The 75-second total runtime is reasonable for the quality of isolation provided (each test gets fresh database and temp directory).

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
execSync(`${cli} plugin import "${pathWithSpaces}"`, { stdio: 'pipe' });

// ❌ WRONG (fails on spaces)
execSync(`${cli} plugin import ${pathWithSpaces}`, { stdio: 'pipe' });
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

Current test coverage:

### System Configuration (13 tests)
- ✅ Config set/get operations
- ✅ Nested config values
- ✅ System secrets
- ✅ Validation errors

### Plugin Lifecycle (8 tests)
- ✅ Import/remove workflow
- ✅ List plugins
- ✅ Configuration set/get
- ✅ Validation errors

### Plugin Packaging (15 tests)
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

### Plugin Generation (3 tests)
- ✅ Error handling for missing templates
- ✅ Error handling for missing config
- ✅ Error handling for non-existent plugins

### Not Yet Covered (Phase 4 In Progress)

**Being added now:**
- Full generation workflow (copying homebridge/dns-external to test-fixtures)
- Ansible validation (ansible-lint, syntax checks, inventory parsing)
- Golden file comparison (byte-for-byte with reference output)
- IPAM allocation (creating dedicated test plugin without Caddy build)
- Capability resolution (multi-plugin setup tests)
- Complete migration of old test suite (~200 remaining test cases)


## Debugging Tests

### Run with Verbose Output

```bash
# Show test output
bun vitest run test-integration --reporter=verbose

# Show CLI command output (remove stdio: 'pipe')
# In test file, temporarily change:
execSync(`${cli} ...`, { stdio: 'inherit' });
```

### Run Single Test

```bash
# Run one test file
bun vitest run test-integration/system/config.test.ts

# Run one test by name
bun vitest run -t "sets system config"
```

### Inspect Test Database

```bash
# In test, add console.log to see database path
console.log('Database:', dbPath);

# Then inspect in another terminal
sqlite3 /tmp/conductor-test-<timestamp>/test.db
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
- **Speed:** 75s vs 10-15s (old suite was faster but less isolated)
- **Reliability:** No test cross-contamination

**Old suite:** 250 tests, 10-15 seconds, shared database
**New suite (initial):** 47 tests, 75 seconds, isolated databases
**New suite (target):** 250+ tests, proper isolation, parallel execution

The initial migration established the foundation with test utilities and proper isolation patterns. Phase 4 is now in progress to migrate all remaining tests from the old suite.