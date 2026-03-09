# Testing Strategy

**Status**: ✅ Complete
**Created**: 2026-03-09
**Last Updated**: 2026-03-09

---

## Overview

Conductor uses a comprehensive testing strategy with three test tiers: **unit tests**, **fast integration tests**, and **slow integration tests**. This document explains when to use each tier, how to organize tests, and best practices for test isolation.

**Key Principle**: Tests should be fast by default, comprehensive when needed, and never leak state between runs.

---

## Test Tiers

### Tier 1: Unit Tests (< 1 second)

**Purpose**: Test individual functions and modules in isolation without external dependencies.

**Command**: `bun test`

**Characteristics**:
- No database access (use in-memory or mocked)
- No filesystem operations (use temporary directories or mocked)
- No network calls (mocked)
- No subprocess execution (mocked)
- Fast feedback loop (< 1 second total)

**When to Use**:
- Testing pure functions (validation, parsing, formatting)
- Testing business logic in isolation
- Testing data transformations
- Testing error handling paths
- During active development (run on every save)

**Example**:
```typescript
// test/manifest/schema.test.ts
import { describe, test, expect } from 'vitest';
import { validateManifest } from '@/manifest/schema';

describe('Manifest Validation', () => {
  test('rejects invalid plugin ID with underscores', () => {
    const manifest = {
      id: 'dns_external', // Invalid: uses underscores
      version: '1.0.0',
      // ...
    };

    expect(() => validateManifest(manifest)).toThrow(
      'Plugin ID must use kebab-case'
    );
  });

  test('accepts valid kebab-case plugin ID', () => {
    const manifest = {
      id: 'dns-external', // Valid: kebab-case
      version: '1.0.0',
      // ...
    };

    expect(() => validateManifest(manifest)).not.toThrow();
  });
});
```

**Organization**:
```
conductor/backend/test/
├── manifest/
│   ├── schema.test.ts          # Manifest validation
│   └── parser.test.ts          # Manifest parsing
├── variables/
│   ├── resolver.test.ts        # Variable resolution
│   └── validator.test.ts       # Variable validation
└── utils/
    ├── shell.test.ts           # Shell escape utilities
    └── validation.test.ts      # General validation
```

---

### Tier 2: Fast Integration Tests (10-20 seconds)

**Purpose**: Test end-to-end workflows without expensive build operations.

**Command**: `bun run test:integration`

**Characteristics**:
- Uses real SQLite database (in-memory or temporary file)
- Uses real filesystem (temporary directories)
- Skips expensive build operations (Nix, Docker, Caddy builds)
- Tests plugin import, configuration, generation
- Tests database schema and migrations
- Moderate feedback loop (10-20 seconds)

**When to Use**:
- Testing plugin lifecycle (import, configure, generate, deploy)
- Testing database operations (CRUD, migrations)
- Testing CLI commands
- Testing variable resolution with real data
- Before every commit (part of pre-commit workflow)

**Example**:
```typescript
// test-integration/plugin-lifecycle.test.ts
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { setupTestDatabase, cleanupTestDatabase } from './helpers/database';
import { importPlugin } from '@/plugin/import';

describe('Plugin Lifecycle', () => {
  let testDb: Database;

  beforeEach(async () => {
    testDb = await setupTestDatabase();
  });

  afterEach(async () => {
    await cleanupTestDatabase(testDb);
  });

  test('imports plugin with valid manifest', async () => {
    const result = await importPlugin({
      pluginPath: './test-fixtures/plugins/homebridge',
      db: testDb,
    });

    expect(result.success).toBe(true);
    expect(result.plugin.id).toBe('homebridge');
  });

  test('rejects plugin with invalid kebab-case ID', async () => {
    const result = await importPlugin({
      pluginPath: './test-fixtures/plugins/invalid_snake_case',
      db: testDb,
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('kebab-case');
  });
});
```

**What Gets Skipped**:
- Nix builds (`nix build .#caddy`)
- Docker builds (`docker build`)
- Actual Terraform apply
- Actual Ansible playbook execution
- Full Caddy builds (3-5 minutes)

**Organization**:
```
conductor/backend/test-integration/
├── plugin-lifecycle.test.ts    # Import, configure, generate
├── plugin-packaging.test.ts    # Package creation/verification
├── variable-resolution.test.ts # Template variable resolution
├── database-migrations.test.ts # Schema migrations
└── helpers/
    ├── database.ts             # Test database setup/teardown
    ├── fixtures.ts             # Test fixture management
    └── assertions.ts           # Custom test assertions
```

---

### Tier 3: Slow Integration Tests (3-5 minutes)

**Purpose**: Test complete workflows including expensive build operations.

**Command**: `bun run test:integration-slow`

**Characteristics**:
- All Tier 2 operations PLUS:
- Real Nix builds (`nix build .#caddy`)
- Real Docker builds (if applicable)
- Full plugin builds (Caddy with modules)
- Comprehensive end-to-end testing
- Slow feedback loop (3-5 minutes)

**When to Use**:
- Before major releases
- Before merging large features
- Weekly CI builds (not on every commit)
- Testing build system changes
- Verifying packaging integrity

**Example**:
```typescript
// test-integration-slow/plugin-build.test.ts
import { describe, test, expect } from 'vitest';
import { buildPlugin } from '@/plugin/build';

describe('Plugin Build (Slow)', () => {
  test('builds Caddy with custom modules', async () => {
    const result = await buildPlugin({
      pluginId: 'caddy',
      skipCache: true, // Force full rebuild
    });

    expect(result.success).toBe(true);
    expect(result.artifacts).toContain('caddy');
    expect(result.buildTime).toBeGreaterThan(60000); // > 1 minute

    // Verify binary has required modules
    const modules = await getCaddyModules(result.binaryPath);
    expect(modules).toContain('github.com/caddy-dns/cloudflare');
  }, 300000); // 5 minute timeout
});
```

**Organization**:
```
conductor/backend/test-integration-slow/
├── plugin-build.test.ts        # Full Nix/Docker builds
├── end-to-end.test.ts          # Complete deployment workflows
└── performance.test.ts         # Performance benchmarks
```

---

## Test Organization Patterns

### File Naming

```
test/                           # Unit tests (mirror src/)
├── manifest/
│   └── schema.test.ts
test-integration/               # Fast integration tests
├── plugin-lifecycle.test.ts
test-integration-slow/          # Slow integration tests
├── plugin-build.test.ts
```

**Convention**:
- Unit tests: `<module>.test.ts` (mirrors `src/<module>.ts`)
- Integration tests: `<feature>.test.ts` (describes workflow)

### Test Fixtures

```
test-fixtures/
├── plugins/
│   ├── homebridge/             # Complete valid plugin
│   ├── invalid_snake_case/     # Invalid naming (for error tests)
│   └── paths-with-spaces/      # Path handling edge cases
├── test-values.yml             # Configuration values
└── golden/
    ├── homebridge/             # Expected output for comparison
    └── caddy/
```

**Fixture Guidelines**:
- Use real plugin structures (not minimal mocks)
- Include edge cases (spaces in paths, special characters)
- Update golden files when output format changes
- Document fixture purpose in README

### Setup/Teardown Patterns

**Use beforeEach/afterEach for isolation**:
```typescript
import { describe, test, beforeEach, afterEach } from 'vitest';

describe('Feature Tests', () => {
  let testDb: Database;
  let tempDir: string;

  beforeEach(async () => {
    testDb = await setupTestDatabase();
    tempDir = await createTempDirectory();
  });

  afterEach(async () => {
    await cleanupTestDatabase(testDb);
    await removeTempDirectory(tempDir);
  });

  test('isolated test 1', async () => {
    // Fresh database and temp dir
  });

  test('isolated test 2', async () => {
    // Fresh database and temp dir
  });
});
```

**Why**:
- Each test starts with clean state
- Tests can run in any order
- No cascading failures from leaked state
- Parallel execution is safe (when using isolated resources)

---

## Test Isolation Best Practices

### Database Isolation

**Problem**: Shared database causes state leakage between tests.

**Solution**: Each test gets its own database instance.

```typescript
// helpers/database.ts
import { Database } from 'bun:sqlite';
import { migrate } from '@/db/migrate';

export async function setupTestDatabase(): Promise<Database> {
  // In-memory database (fast, isolated)
  const db = new Database(':memory:');

  // Run migrations
  await migrate(db);

  return db;
}

export async function cleanupTestDatabase(db: Database): Promise<void> {
  db.close();
}
```

**Alternative (for slower tests)**:
```typescript
// Use temporary file if in-memory doesn't work
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function setupTestDatabase(): Promise<Database> {
  const tempDir = await mkdtemp(join(tmpdir(), 'conductor-test-'));
  const dbPath = join(tempDir, 'test.db');
  const db = new Database(dbPath);

  await migrate(db);

  return db;
}
```

### Filesystem Isolation

**Problem**: Tests create files that persist between runs.

**Solution**: Use temporary directories that are cleaned up.

```typescript
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function createTempDirectory(): Promise<string> {
  return await mkdtemp(join(tmpdir(), 'conductor-test-'));
}

export async function removeTempDirectory(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}
```

**Usage**:
```typescript
let tempDir: string;

beforeEach(async () => {
  tempDir = await createTempDirectory();
});

afterEach(async () => {
  await removeTempDirectory(tempDir);
});

test('creates plugin files', async () => {
  const pluginPath = join(tempDir, 'homebridge');
  await generatePlugin({ pluginPath, ... });

  // Assert files created in tempDir
  // Will be cleaned up after test
});
```

### Environment Isolation

**Problem**: Tests modify environment variables that affect other tests.

**Solution**: Save and restore environment in setup/teardown.

```typescript
let originalEnv: Record<string, string | undefined>;

beforeEach(() => {
  // Save current environment
  originalEnv = { ...process.env };
});

afterEach(() => {
  // Restore environment
  process.env = { ...originalEnv };
});

test('uses custom config path', () => {
  process.env.CONDUCTOR_CONFIG = '/custom/path';
  // Test with custom path
  // Will be restored after test
});
```

---

## Common Test Pitfalls

### Pitfall 1: State Leakage

**Problem**: Test A creates data, Test B assumes it exists, Test C fails when run alone.

**Example**:
```typescript
// ❌ BAD: Tests depend on execution order
test('creates plugin', async () => {
  await importPlugin({ pluginId: 'homebridge', ... });
});

test('updates plugin config', async () => {
  // Assumes 'homebridge' exists from previous test
  await setPluginConfig('homebridge', { ... });
});
```

**Fix**:
```typescript
// ✅ GOOD: Each test is independent
test('creates plugin', async () => {
  const db = await setupTestDatabase();
  await importPlugin({ pluginId: 'homebridge', db });
  await cleanupTestDatabase(db);
});

test('updates plugin config', async () => {
  const db = await setupTestDatabase();
  // Create plugin in this test
  await importPlugin({ pluginId: 'homebridge', db });
  await setPluginConfig('homebridge', { ... }, db);
  await cleanupTestDatabase(db);
});
```

### Pitfall 2: Unquoted Paths

**Problem**: Tests pass on Linux, fail on macOS with spaces in paths.

**Example**:
```typescript
// ❌ BAD: Breaks with spaces in path
test('builds plugin', () => {
  execSync(`cd ${pluginPath} && make build`);
});
```

**Fix**:
```typescript
// ✅ GOOD: Quotes handle spaces
test('builds plugin', () => {
  execSync(`cd "${pluginPath}" && make build`);
});

// ✅ BETTER: Use shellEscape utility
import { shellEscape } from '@/utils/shell';
test('builds plugin', () => {
  execSync(`cd ${shellEscape(pluginPath)} && make build`);
});
```

**Test Coverage**:
```typescript
// Always test with paths containing spaces
const testCases = [
  { name: 'simple path', path: '/tmp/conductor' },
  { name: 'path with spaces', path: '/tmp/conductor test/build' },
  { name: 'path with quotes', path: '/tmp/conductor "test"/build' },
];

for (const { name, path } of testCases) {
  test(`handles ${name}`, () => {
    // Test with each path variant
  });
}
```

### Pitfall 3: Hardcoded Paths

**Problem**: Tests only work on specific machines.

**Example**:
```typescript
// ❌ BAD: Hardcoded user path
test('imports plugin', async () => {
  await importPlugin({
    pluginPath: '/Users/operator/hobby/infra/plugins/homebridge',
  });
});
```

**Fix**:
```typescript
// ✅ GOOD: Relative paths
test('imports plugin', async () => {
  await importPlugin({
    pluginPath: './test-fixtures/plugins/homebridge',
  });
});

// ✅ GOOD: Dynamic resolution
import { join } from 'node:path';
test('imports plugin', async () => {
  const fixturesDir = join(__dirname, '../test-fixtures');
  await importPlugin({
    pluginPath: join(fixturesDir, 'plugins/homebridge'),
  });
});
```

### Pitfall 4: Async Cleanup Not Awaited

**Problem**: Cleanup doesn't finish before next test starts.

**Example**:
```typescript
// ❌ BAD: Cleanup not awaited
afterEach(() => {
  cleanupTestDatabase(testDb); // Missing await!
  removeTempDirectory(tempDir); // Missing await!
});
```

**Fix**:
```typescript
// ✅ GOOD: All cleanup awaited
afterEach(async () => {
  await cleanupTestDatabase(testDb);
  await removeTempDirectory(tempDir);
});
```

---

## CI/CD Integration

### GitHub Actions Workflow (Example)

```yaml
# .github/workflows/test.yml
name: Test

on: [push, pull_request]

jobs:
  unit-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: oven-sh/setup-bun@v1
      - run: bun install
      - run: bun test
      # Fast: < 1 second

  fast-integration:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v3
      - uses: oven-sh/setup-bun@v1
      - run: bun install
      - run: bun run test:integration
      # Moderate: 10-20 seconds

  slow-integration:
    runs-on: ubuntu-latest
    # Only on main branch or release tags
    if: github.ref == 'refs/heads/main' || startsWith(github.ref, 'refs/tags/')
    steps:
      - uses: actions/checkout@v3
      - uses: cachix/install-nix-action@v20
      - uses: oven-sh/setup-bun@v1
      - run: bun install
      - run: bun run test:integration-slow
      # Slow: 3-5 minutes
```

### Test Execution Strategy

**On every commit**:
- ✅ Unit tests (< 1s)
- ✅ Fast integration tests (10-20s)
- ❌ Slow integration tests (too slow for every commit)

**On main branch**:
- ✅ Unit tests
- ✅ Fast integration tests
- ✅ Slow integration tests (full coverage)

**On pull requests**:
- ✅ Unit tests
- ✅ Fast integration tests
- ⚠️ Slow integration tests (optional, can be triggered manually)

**Before release**:
- ✅ All test tiers (comprehensive validation)

---

## Test Coverage Goals

**Target Coverage**:
- Unit tests: 80%+ line coverage
- Integration tests: All critical user workflows
- Slow tests: All build variants

**What to Cover**:
- ✅ Happy paths (valid inputs, expected outputs)
- ✅ Error paths (invalid inputs, expected errors)
- ✅ Edge cases (empty arrays, null values, special characters)
- ✅ Boundary conditions (min/max values, limits)
- ✅ Platform-specific behavior (paths with spaces on macOS)

**What NOT to Cover**:
- ❌ Third-party library internals (trust the library)
- ❌ Framework code (trust the framework)
- ❌ Getter/setter boilerplate (focus on logic)

---

## Test Naming Conventions

**Pattern**: `<behavior> [when <condition>] [should <expected outcome>]`

**Examples**:
```typescript
// ✅ GOOD: Descriptive test names
test('rejects plugin ID with underscores', () => { ... });
test('accepts valid kebab-case plugin ID', () => { ... });
test('imports plugin when manifest is valid', () => { ... });
test('throws error when required field is missing', () => { ... });

// ❌ BAD: Vague test names
test('plugin validation', () => { ... });
test('works', () => { ... });
test('error case', () => { ... });
```

**Benefits**:
- Self-documenting (no need to read test body)
- Clear failure messages ("rejects plugin ID with underscores FAILED")
- Easy to understand coverage gaps

---

## Future Improvements

### Planned (Phase 1+)

- **Parallel test execution** - Run tests concurrently with isolated resources
- **Test flakiness tracking** - Identify and fix unreliable tests
- **Performance regression testing** - Alert on significant slowdowns
- **Visual regression testing** - Screenshot comparison for UI components
- **Mutation testing** - Verify test suite quality with mutations

### Spike Needed

- **Vitest migration** - Evaluate Vitest for better isolation and parallel execution
- **Containerized test environments** - Docker/Podman for complete isolation
- **Test utility library** - Shared helpers for common patterns

---

## Related Documents

- [INTEGRATION_TESTS.md](../conductor/backend/INTEGRATION_TESTS.md) - Integration test implementation details
- [CLAUDE.md](../CLAUDE.md) - Rule 7.4: Run tests before committing
- [POST_PHASE0_P4_RETROSPECTIVE.md](POST_PHASE0_P4_RETROSPECTIVE.md) - Testing lessons learned
- [plans/P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md](../plans/P0PART4_RETROSPECTIVE_IMPLEMENTATION_PLAN.md) - Test stabilization spike

---

## Quick Reference

**Run tests**:
```bash
# Unit tests (< 1s)
bun test

# Fast integration (10-20s)
bun run test:integration

# Slow integration (3-5min)
bun run test:integration-slow

# All tests
bun test && bun run test:integration && bun run test:integration-slow
```

**Before committing**:
```bash
bun test && bun run test:integration
```

**Before releasing**:
```bash
bun test && bun run test:integration && bun run test:integration-slow
```

---

**Version History**:
- **2026-03-09**: Initial version - Three-tier testing strategy established
- **Status**: Complete and approved
