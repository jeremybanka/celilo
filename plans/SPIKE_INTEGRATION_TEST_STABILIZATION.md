# Spike: Integration Test Stabilization

**Created**: 2026-03-09
**Status**: 📋 Investigation
**Priority**: THIRD (Critical)
**Estimated Effort**: 2-3 hours (spike), 8-12 hours (implementation)

---

## Problem Statement

Current integration tests have reliability and maintainability issues:

1. **State Leakage**: Tests fail if run out of order or multiple times
2. **Hard to Debug**: 1600-line monolithic test file is difficult to navigate
3. **Brittle**: Pre-existing failures block new test development
4. **Slow Feedback**: All-or-nothing approach (can't run subset easily)

**Evidence from Phase 0 Part 4:**
- Test failures in `test:integration` due to missing plugins from previous runs
- Path handling issues discovered late (would benefit from better isolation)
- Plugin removal tests leave database in unexpected state

---

## Current State Analysis

### Test Infrastructure

**File**: `conductor/backend/test-integration.ts` (1600 lines)

**Current Approach**:
```typescript
// Custom test runner using execSync for CLI commands
function runCommand(command: string, expectSuccess = true): string {
  const output = execSync(command, {
    cwd: process.cwd(),
    encoding: 'utf-8',
    stdio: 'pipe',
  });
  // Track pass/fail counts
}

// Single async function with all tests
async function runIntegrationTests(): Promise<void> {
  // Setup
  const TEST_DB = '/tmp/conductor-integration-test.db';

  // Test 1: System Configuration
  // Test 2: Homebridge Plugin
  // Test 3: Plugin Packaging
  // Test 4: DNS External Plugin
  // Test 5: Ansible Validation
  // Test 6: Caddy Plugin

  // Cleanup
}
```

**Issues**:
1. **No test isolation**: Single database shared across all tests
2. **Sequential execution**: Can't run tests in parallel
3. **Fragile cleanup**: If test fails mid-run, cleanup doesn't happen
4. **Hard to debug**: 1600-line file, no way to run individual tests
5. **Custom runner**: Reinventing test framework capabilities

### Unit Tests (Working Well)

**Framework**: Vitest
**Files**: `src/**/*.test.ts` (494 tests)
**Approach**: Proper isolation, fast execution, great DX

```typescript
import { describe, test, expect, beforeEach, afterEach } from 'vitest';

describe('Feature Tests', () => {
  let testDb: Database;

  beforeEach(async () => {
    testDb = await setupTestDatabase();
  });

  afterEach(async () => {
    await cleanupTestDatabase(testDb);
  });

  test('isolated test', () => {
    // Each test gets fresh state
  });
});
```

**Why this works**: Vitest provides isolation, parallel execution, clear output.

---

## Investigation Areas

### 1. Vitest Migration for Integration Tests

**Current**: Custom test runner with execSync
**Proposed**: Use Vitest for integration tests too

**Benefits**:
- ✅ Built-in test isolation (`beforeEach`/`afterEach`)
- ✅ Parallel test execution (run independent tests concurrently)
- ✅ Better error messages (stack traces, diffs)
- ✅ Watch mode (re-run only changed tests)
- ✅ Test filtering (`bun test --grep "plugin import"`)
- ✅ Familiar API (already using for unit tests)
- ✅ VS Code integration (test explorer)

**Migration Approach**:

**Option A: Incremental Migration** (Recommended)
1. Keep current `test-integration.ts` working
2. Create `test-integration/` directory with Vitest tests
3. Migrate tests one section at a time
4. Remove old test file when complete

**Option B: Big Bang Migration**
1. Convert entire test-integration.ts to Vitest in one go
2. Higher risk, but faster if successful

<!-- COMMENT
Let's do this.
-->

**Example Vitest Integration Test**:
```typescript
// test-integration/plugin-import.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { Database } from 'bun:sqlite';
import { importPlugin } from '@/plugin/import';

describe('Plugin Import', () => {
  let testDb: Database;
  let tempDir: string;

  beforeEach(async () => {
    // Fresh database for each test
    tempDir = await createTempDirectory();
    testDb = new Database(join(tempDir, 'test.db'));
    await migrate(testDb);
  });

  afterEach(async () => {
    testDb.close();
    await removeTempDirectory(tempDir);
  });

  test('imports valid plugin', async () => {
    const result = await importPlugin({
      sourcePath: './test-fixtures/plugins/artifact-test',
      db: testDb,
    });

    expect(result.success).toBe(true);
    expect(result.pluginId).toBe('artifact-test');
  });

  test('rejects plugin with invalid manifest', async () => {
    const result = await importPlugin({
      sourcePath: './test-fixtures/invalid-plugin',
      db: testDb,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('Manifest validation failed');
  });
});
```

**Estimated Effort**: 6-8 hours to migrate all tests

---

### 2. Test Utility Functions

**Problem**: Repeated setup/teardown code across tests

**Solution**: Shared test utilities in `src/test-utils/`

<!-- COMMENT
Let's do this *FIRST*
-->

**Proposed Utilities**:

**File**: `src/test-utils/database.ts`
```typescript
import { Database } from 'bun:sqlite';
import { migrate } from '@/db/migrate';

/**
 * Create isolated test database (in-memory)
 */
export async function setupTestDatabase(): Promise<Database> {
  const db = new Database(':memory:');
  await migrate(db);
  return db;
}

/**
 * Create isolated test database (temporary file)
 * Use when in-memory doesn't work (e.g., testing CLI commands)
 */
export async function setupTestDatabaseFile(): Promise<{
  db: Database;
  path: string;
}> {
  const tempDir = await createTempDirectory();
  const dbPath = join(tempDir, 'test.db');
  const db = new Database(dbPath);
  await migrate(db);
  return { db, path: dbPath };
}

/**
 * Clean up test database
 */
export async function cleanupTestDatabase(db: Database): Promise<void> {
  db.close();
}

/**
 * Seed test database with common data
 */
export async function seedTestData(db: Database, plugins: string[]): Promise<void> {
  // Import common test plugins
  for (const pluginId of plugins) {
    await importPlugin({
      sourcePath: `./test-fixtures/plugins/${pluginId}`,
      db,
    });
  }
}
```

**File**: `src/test-utils/filesystem.ts`
```typescript
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Create temporary directory for test
 */
export async function createTempDirectory(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'conductor-test-'));
}

/**
 * Remove temporary directory (with retry for locked files)
 */
export async function removeTempDirectory(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true });
  } catch (error) {
    // Retry once after 100ms (helps with file locking issues)
    await new Promise((resolve) => setTimeout(resolve, 100));
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Copy test fixture to temporary directory
 */
export async function copyFixture(
  fixturePath: string,
  destPath: string,
): Promise<void> {
  await cp(fixturePath, destPath, { recursive: true });
}
```

**File**: `src/test-utils/plugins.ts`
```typescript
/**
 * Import plugin for testing
 */
export async function importTestPlugin(
  pluginId: string,
  db: Database,
): Promise<void> {
  const result = await importPlugin({
    sourcePath: `./test-fixtures/plugins/${pluginId}`,
    db,
  });
  if (!result.success) {
    throw new Error(`Failed to import test plugin ${pluginId}: ${result.error}`);
  }
}

/**
 * Configure plugin with test values
 */
export async function configureTestPlugin(
  pluginId: string,
  config: Record<string, string>,
  db: Database,
): Promise<void> {
  for (const [key, value] of Object.entries(config)) {
    await setPluginConfig(pluginId, key, value, db);
  }
}

/**
 * Import and configure plugin in one call
 */
export async function setupTestPlugin(
  pluginId: string,
  config: Record<string, string>,
  db: Database,
): Promise<void> {
  await importTestPlugin(pluginId, db);
  await configureTestPlugin(pluginId, config, db);
}
```

**File**: `src/test-utils/fixtures.ts`
```typescript
import * as yaml from 'yaml';

/**
 * Load test values from test-fixtures/test-values.yml
 */
export async function loadTestValues(): Promise<any> {
  const content = await readFile('./test-fixtures/test-values.yml', 'utf-8');
  return yaml.parse(content);
}

/**
 * Get test config for specific plugin
 */
export async function getTestPluginConfig(pluginId: string): Promise<any> {
  const values = await loadTestValues();
  return values.plugins[pluginId];
}

/**
 * Create test fixture with custom values
 */
export async function createTestFixture(
  templatePath: string,
  values: Record<string, any>,
  outputPath: string,
): Promise<void> {
  const template = await readFile(templatePath, 'utf-8');
  const resolved = resolveTemplate(template, values);
  await writeFile(outputPath, resolved);
}
```

**Estimated Effort**: 2-3 hours to create utilities, 2 hours to refactor tests to use them

---

### 3. Containerized Test Environments

**Problem**: Tests interfere with developer's local environment

**Current Issues**:
- Tests create files in `/tmp/conductor/`
- Tests use local database file
- Tests can't run in true isolation on same machine

**Solution**: Docker/Podman containers for test isolation

<!-- COMMENT
Let's defer this. And yes, let's move all of this to a `design/future/CI_CD.md` file.
-->

**Approach A: Docker Compose per Test Suite** (Recommended for CI)

```yaml
# test-integration/docker-compose.test.yml
version: '3.8'
services:
  test-runner:
    image: oven/bun:latest
    volumes:
      - ../:/workspace
    working_dir: /workspace/conductor/backend
    command: bun run test:integration
    environment:
      CONDUCTOR_DB_PATH: /tmp/test.db
      CONDUCTOR_DATA_DIR: /tmp/conductor
    tmpfs:
      - /tmp
```

**Benefits**:
- ✅ Complete isolation (container is destroyed after test)
- ✅ Consistent environment (same Node/Bun version)
- ✅ Clean state guaranteed
- ✅ Works in CI without changes

**Drawbacks**:
- ❌ Slower startup (container creation overhead)
- ❌ More complex local development
- ❌ Requires Docker installed

**Approach B: Testcontainers** (Best of both worlds)

```typescript
import { GenericContainer } from 'testcontainers';

describe('Integration Tests with Containers', () => {
  let container: StartedTestContainer;

  beforeAll(async () => {
    container = await new GenericContainer('oven/bun')
      .withExposedPorts(5432)
      .withCopyFilesToContainer([
        { source: './src', target: '/app/src' },
        { source: './test-fixtures', target: '/app/test-fixtures' },
      ])
      .start();
  });

  afterAll(async () => {
    await container.stop();
  });

  test('runs in isolated container', async () => {
    const { exitCode, output } = await container.exec([
      'bun',
      'test',
      'src/plugin/import.test.ts',
    ]);
    expect(exitCode).toBe(0);
  });
});
```

**Benefits**:
- ✅ Programmatic container management
- ✅ Works locally and in CI
- ✅ Cleanup automatic (even on test failure)

**Drawbacks**:
- ❌ Additional dependency
- ❌ Learning curve

**Recommendation**: Start without containers, evaluate if isolation issues persist after Vitest migration.

**Estimated Effort**: 3-4 hours if needed

<!-- COMMENT
I'm very open to this strategy. Perhaps we tackle this when we implement CI/CD. Let's add this to the CI_CD plan.
-->

---

### 4. Integration Test Split Strategy

**Problem**: 1600-line monolithic test file

**Solution**: Split into focused test suites

**Proposed Structure**:

```
conductor/backend/test-integration/
├── setup.ts                    # Shared setup utilities
├── plugin/
│   ├── import.test.ts         # Plugin import tests
│   ├── configure.test.ts      # Plugin configuration tests
│   ├── generate.test.ts       # Template generation tests
│   └── packaging.test.ts      # Package/audit tests
├── system/
│   ├── config.test.ts         # System configuration tests
│   └── secrets.test.ts        # System secrets tests
├── capabilities/
│   ├── registration.test.ts   # Capability registration tests
│   └── dependencies.test.ts   # Capability dependency tests
├── ansible/
│   ├── validation.test.ts     # Ansible syntax validation
│   └── inventory.test.ts      # Inventory generation tests
└── e2e/
    ├── homebridge.test.ts     # Full homebridge lifecycle
    ├── dns-external.test.ts   # Full dns-external lifecycle
    └── caddy.test.ts          # Full caddy lifecycle (slow)
```

<!-- COMMENT
Let's do this now
-->

**Benefits of Split Structure**:

1. **Focused Tests**: Each file tests one feature area
2. **Parallel Execution**: Independent suites run concurrently
3. **Easier Navigation**: Find tests quickly
4. **Better Error Messages**: Clear which area failed
5. **Selective Running**: `bun test plugin/` runs only plugin tests
6. **Smaller PRs**: Changes to one area don't require reviewing entire test file

**Test Classification**:

**Fast Tests** (< 1 second each):
- `plugin/import.test.ts` - Uses in-memory DB
- `plugin/configure.test.ts` - Uses in-memory DB
- `system/config.test.ts` - No external dependencies

**Medium Tests** (1-5 seconds each):
- `plugin/generate.test.ts` - File I/O
- `plugin/packaging.test.ts` - Tar operations
- `ansible/validation.test.ts` - Spawns ansible-lint

**Slow Tests** (> 5 seconds each):
- `e2e/caddy.test.ts` - Full build (3-5 minutes)
- `ansible/inventory.test.ts` - Complex generation

**Vitest Configuration**:
```typescript
// vitest.config.ts
export default defineConfig({
  test: {
    // Run fast tests in parallel
    include: ['test-integration/**/*.test.ts'],
    exclude: ['test-integration/e2e/**'],
    threads: true,
    maxThreads: 4,
  },
});

// vitest.config.slow.ts
export default defineConfig({
  test: {
    // Run slow tests sequentially
    include: ['test-integration/e2e/**/*.test.ts'],
    threads: false,
    timeout: 300000, // 5 minutes
  },
});
```

**Package.json Scripts**:
```json
{
  "test:integration": "vitest run --config vitest.config.ts",
  "test:integration:watch": "vitest --config vitest.config.ts",
  "test:integration:slow": "vitest run --config vitest.config.slow.ts",
  "test:integration:plugin": "vitest run test-integration/plugin/",
  "test:integration:e2e": "vitest run test-integration/e2e/"
}
```

**Estimated Effort**: 4-6 hours to split and reorganize tests

---

## Shared Fixtures Strategy

**Problem**: Each test suite needs access to test plugins and values

**Solution**: Centralized fixture management

<!-- COMMENT
Let's put this in the "do this first" category.
-->

**Approach**: Test Utilities + Shared Setup

```typescript
// test-integration/setup.ts
import { loadTestValues } from '@/test-utils/fixtures';
import { setupTestDatabase } from '@/test-utils/database';

export interface TestContext {
  db: Database;
  tempDir: string;
  testValues: any;
}

export async function setupIntegrationTest(): Promise<TestContext> {
  const tempDir = await createTempDirectory();
  const db = await setupTestDatabase();
  const testValues = await loadTestValues();

  return { db, tempDir, testValues };
}

export async function teardownIntegrationTest(ctx: TestContext): Promise<void> {
  ctx.db.close();
  await removeTempDirectory(ctx.tempDir);
}
```

**Usage in Tests**:
```typescript
// test-integration/plugin/import.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { setupIntegrationTest, teardownIntegrationTest } from '../setup';

describe('Plugin Import', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await teardownIntegrationTest(ctx);
  });

  test('imports artifact-test plugin', async () => {
    const result = await importPlugin({
      sourcePath: './test-fixtures/plugins/artifact-test',
      db: ctx.db,
    });
    expect(result.success).toBe(true);
  });
});
```

**Benefits**:
- ✅ Consistent setup across all tests
- ✅ Easy to add new shared resources
- ✅ Clear teardown guarantees
- ✅ Type-safe test context

---

## Dependency Management Between Suites

**Problem**: Some tests depend on others (e.g., Caddy requires dns-external)

**Anti-Pattern**: Test suites depending on execution order
```typescript
// ❌ BAD: Test B depends on Test A running first
test('Test A: import dns-external', () => { ... });
test('Test B: import caddy (requires dns-external)', () => { ... });
```

**Solution**: Each test sets up its own dependencies

<!-- COMMENT
Great. let's do this.
-->

```typescript
// ✅ GOOD: Test explicitly sets up dependencies
describe('Caddy Plugin', () => {
  beforeEach(async () => {
    // Import dns-external (Caddy dependency)
    await setupTestPlugin('dns-external', {
      hostname: 'dns-ext',
      vps_ip: '192.0.2.20',
      // ... full config
    }, ctx.db);

    // Now import caddy
    await setupTestPlugin('caddy', {
      hostname: 'www',
      domain: 'example.com',
      // ... config
    }, ctx.db);
  });

  test('caddy uses dns-external capability', () => {
    // Both plugins are set up, test can run
  });
});
```

**Helper for Complex Dependencies**:
```typescript
// src/test-utils/dependencies.ts
export async function setupPluginWithDependencies(
  pluginId: string,
  config: Record<string, string>,
  db: Database,
): Promise<void> {
  // Look up dependencies from manifest
  const manifest = await readPluginManifest(pluginId);

  // Recursively set up required capabilities
  for (const req of manifest.requires?.capabilities || []) {
    const provider = await findCapabilityProvider(req.name);
    if (!provider) {
      throw new Error(`No provider for capability: ${req.name}`);
    }
    await setupTestPlugin(provider, getTestPluginConfig(provider), db);
  }

  // Set up target plugin
  await setupTestPlugin(pluginId, config, db);
}
```

---

## Recommendations

### Phase 1: Quick Wins (1-2 hours)
1. ✅ Create test utility functions (`src/test-utils/`)
2. ✅ Extract common setup/teardown patterns
3. ✅ Add helper for plugin import/configure

<!-- COMMENT
Yes
-->

### Phase 2: Vitest Migration (6-8 hours)
1. ✅ Create `test-integration/` directory
2. ✅ Migrate one test suite (e.g., plugin import)
3. ✅ Verify isolation works
4. ✅ Migrate remaining suites incrementally
5. ✅ Remove old test-integration.ts

<!-- COMMENT
Yes
-->

### Phase 3: Test Organization (2-3 hours)
1. ✅ Split tests by feature area
2. ✅ Configure parallel execution
3. ✅ Add test filtering scripts
4. ✅ Update CI/CD to use new structure

<!-- COMMENT
Yes.
-->

### Phase 4: Advanced (if needed)
1. ⏸️ Evaluate containerization (only if isolation issues remain)
2. ⏸️ Add performance benchmarks
3. ⏸️ Add mutation testing

<!-- COMMENT
defer
-->

---

## Success Metrics

**Test Reliability**:
- [ ] Tests pass consistently (no flakiness)
- [ ] Tests can run in any order
- [ ] Tests can run multiple times without cleanup issues

**Developer Experience**:
- [ ] Can run individual test suites
- [ ] Can run tests in watch mode
- [ ] Clear error messages when tests fail
- [ ] Fast feedback (< 20 seconds for fast tests)

**Maintainability**:
- [ ] Test files < 200 lines each
- [ ] Easy to add new tests
- [ ] Shared utilities reduce duplication
- [ ] Test organization matches feature organization

---

## Next Steps

1. **Create test utilities** - Start with `src/test-utils/database.ts`
2. **Proof of concept** - Migrate plugin import tests to Vitest
3. **Validate approach** - Ensure isolation works, no regressions
4. **Full migration** - Convert all integration tests
5. **Update documentation** - Document new test structure

---

## Related Documents

- [TESTING_STRATEGY.md](../design/TESTING_STRATEGY.md) - Overall testing strategy
- [INTEGRATION_TESTS.md](../conductor/backend/INTEGRATION_TESTS.md) - Current integration test docs
- [POST_PHASE0_P4_RETROSPECTIVE.md](../design/POST_PHASE0_P4_RETROSPECTIVE.md) - Retrospective findings

---

**Created**: 2026-03-09
**Owner**: Paul Banka, Claude
**Status**: Ready for implementation
**Decision Required**: Approve Vitest migration approach before starting Phase 2
