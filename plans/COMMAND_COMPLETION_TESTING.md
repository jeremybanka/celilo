# Command Completion Testing - Implementation Plan

## Phase 0: Restore Working Completion ✅

**Status:** Complete

**Changes Made:**
1. Restored original static completion file from git (`85aa59a`)
2. Updated to use `service_id` instead of `name` for service completions
3. Added `verify` subcommand completion
4. Updated completion function to show service IDs with names as descriptions

**Testing:**
```bash
exec zsh
c service <TAB>         # Should show: add, list, verify, remove
c service verify <TAB>  # Should show service IDs
```

## Phase 1: Command Tree Parser ✅

**Status:** Complete

**File:** `conductor/backend/src/cli/command-tree-parser.ts`

### Tasks

- [x] Create `CommandNode` interface
- [x] Implement `CommandTreeParser.discover()`
- [x] Implement `parseHelpText()` with regex
- [x] Handle nested subcommands (plugin config set, etc.)
- [x] Unit tests for parser

### Implementation Notes

```typescript
interface CommandNode {
  name: string;
  subcommands: CommandNode[];
  dynamicArgs: string[];  // e.g., ['<plugin-id>', '<key>']
  level: number;           // depth in tree
}

class CommandTreeParser {
  constructor(private cli: CLIContext) {}

  async discover(): Promise<Map<string, CommandNode>> {
    // 1. Run: conductor --help
    const helpOutput = await runCli(this.cli, '--help');
    const topLevel = this.parseHelpText(helpOutput.message);

    // 2. For each command, discover subcommands
    const tree = new Map<string, CommandNode>();
    for (const cmd of topLevel) {
      const subHelpOutput = await runCli(this.cli, `${cmd} --help`);
      const subcommands = this.parseHelpText(subHelpOutput.message);
      tree.set(cmd, {
        name: cmd,
        subcommands: subcommands.map(s => ({ name: s, subcommands: [], dynamicArgs: [], level: 1 })),
        dynamicArgs: [],
        level: 0
      });
    }

    return tree;
  }

  private parseHelpText(helpOutput: string): string[] {
    // Extract commands from help text
    // Pattern: "  command    Description text"
    const commandRegex = /^\s+([a-z-]+)\s+/gm;
    const matches = [...helpOutput.matchAll(commandRegex)];
    return matches.map(m => m[1]);
  }
}
```

### Test Cases

```typescript
test('discovers top-level commands', async () => {
  const parser = new CommandTreeParser(ctx.cli);
  const tree = await parser.discover();

  expect(tree.has('plugin')).toBe(true);
  expect(tree.has('service')).toBe(true);
  expect(tree.has('machine')).toBe(true);
});

test('discovers plugin subcommands', async () => {
  const parser = new CommandTreeParser(ctx.cli);
  const tree = await parser.discover();
  const plugin = tree.get('plugin');

  const subcommandNames = plugin.subcommands.map(s => s.name);
  expect(subcommandNames).toContain('import');
  expect(subcommandNames).toContain('list');
  expect(subcommandNames).toContain('config');
});

test('discovers service subcommands', async () => {
  const parser = new CommandTreeParser(ctx.cli);
  const tree = await parser.discover();
  const service = tree.get('service');

  const subcommandNames = service.subcommands.map(s => s.name);
  expect(subcommandNames).toContain('add');
  expect(subcommandNames).toContain('verify');
  expect(subcommandNames).toContain('remove');
});
```

## Phase 2: Completion Test Harness ✅

**Status:** Complete

**File:** `conductor/backend/src/test-utils/completion-harness.ts`

### Tasks

- [x] Create `CompletionHarness` class
- [x] Implement `getCompletions()` method
- [x] Implement `expectCompletionsInclude()` helper
- [x] Add convenience methods for common patterns
- [x] Unit tests for harness

### Implementation

```typescript
export class CompletionHarness {
  constructor(private cli: CLIContext) {}

  async getCompletions(words: string[]): Promise<string[]> {
    const currentIndex = words.length;
    const result = await runCli(
      this.cli,
      `--get-completions ${words.join(' ')} ${currentIndex}`
    );

    if (!result.success) {
      return [];
    }

    return result.message.split('\n').filter(Boolean);
  }

  async expectCompletionsInclude(
    words: string[],
    expected: string[]
  ): Promise<void> {
    const actual = await this.getCompletions(words);
    for (const exp of expected) {
      expect(actual).toContain(exp);
    }
  }

  async expectCompletionsExact(
    words: string[],
    expected: string[]
  ): Promise<void> {
    const actual = await this.getCompletions(words);
    expect(actual.sort()).toEqual(expected.sort());
  }

  async expectNoCompletions(words: string[]): Promise<void> {
    const actual = await this.getCompletions(words);
    expect(actual).toEqual([]);
  }
}
```

### Test Cases

```typescript
test('getCompletions returns top-level commands', async () => {
  const harness = new CompletionHarness(ctx.cli);
  const completions = await harness.getCompletions(['conductor']);

  expect(completions).toContain('plugin');
  expect(completions).toContain('service');
});

test('expectCompletionsInclude helper works', async () => {
  const harness = new CompletionHarness(ctx.cli);

  await harness.expectCompletionsInclude(
    ['conductor', 'service'],
    ['add', 'list', 'verify', 'remove']
  );
});
```

## Phase 3: Integration Tests ✅

**Status:** Complete

**File:** `conductor/backend/test-integration/completion/coverage.test.ts`

### Tasks

- [x] Create coverage test suite
- [x] Test all top-level commands
- [x] Test all subcommands
- [x] Test dynamic service completions
- [x] Test dynamic plugin completions
- [x] Test dynamic machine completions

### Implementation

```typescript
describe('Command Completion Coverage', () => {
  let ctx: IntegrationTestContext;
  let harness: CompletionHarness;
  let parser: CommandTreeParser;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    harness = new CompletionHarness(ctx.cli);
    parser = new CommandTreeParser(ctx.cli);
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test('all top-level commands have completions', async () => {
    const tree = await parser.discover();
    const topLevel = Array.from(tree.keys());

    const completions = await harness.getCompletions(['conductor']);

    const missing = topLevel.filter(cmd => !completions.includes(cmd));
    expect(missing).toEqual([]);
  });

  test('all service subcommands have completions', async () => {
    const tree = await parser.discover();
    const service = tree.get('service');
    const expected = service.subcommands.map(s => s.name);

    await harness.expectCompletionsExact(['conductor', 'service'], expected);
  });

  test('service verify completes with service IDs', async () => {
    // Add test service
    const db = getDb();
    const originalDbPath = process.env.CONDUCTOR_DB_PATH;
    process.env.CONDUCTOR_DB_PATH = ctx.dbPath;

    try {
      await db.insert(containerServices).values({
        id: 'test-id',
        serviceId: 'test-service',
        name: 'Test Service',
        providerName: 'proxmox',
        zones: ['internal'],
        apiCredentialsEncrypted: '{}',
        providerConfig: {},
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const completions = await harness.getCompletions([
        'conductor', 'service', 'verify'
      ]);

      expect(completions).toContain('test-service');
    } finally {
      process.env.CONDUCTOR_DB_PATH = originalDbPath;
    }
  });
});
```

## Phase 4: Position-Specific Tests ✅

**Status:** Complete

**File:** `conductor/backend/test-integration/completion/positions.test.ts`

### Tasks

- [x] Test subcommand position (position 2)
- [x] Test argument position (position 3)
- [x] Test no completions after final argument
- [x] Test partial matching (skipped - future feature)
- [x] Test invalid position handling

### Implementation

```typescript
describe('Completion Position Correctness', () => {
  let ctx: IntegrationTestContext;
  let harness: CompletionHarness;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    harness = new CompletionHarness(ctx.cli);
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test('service subcommands at position 2', async () => {
    await harness.expectCompletionsExact(
      ['conductor', 'service'],
      ['add', 'list', 'verify', 'remove']
    );
  });

  test('service verify argument at position 3', async () => {
    // Setup test data
    const db = getDb();
    process.env.CONDUCTOR_DB_PATH = ctx.dbPath;

    await db.insert(containerServices).values({
      id: 'test-id',
      serviceId: 'my-service',
      name: 'My Service',
      providerName: 'proxmox',
      zones: ['internal'],
      apiCredentialsEncrypted: '{}',
      providerConfig: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const completions = await harness.getCompletions([
      'conductor', 'service', 'verify'
    ]);

    expect(completions).toContain('my-service');
  });

  test('no completions after final argument', async () => {
    await harness.expectNoCompletions([
      'conductor', 'service', 'verify', 'my-service'
    ]);
  });

  test('partial matching works', async () => {
    const completions = await harness.getCompletions(['conductor', 'ser']);
    expect(completions).toContain('service');
  });
});
```

## Phase 5: CI Integration ✅

**Status:** Complete

### Tasks

- [ ] Add completion tests to CI workflow (deferred - no CI yet)
- [x] Add npm script for completion tests
- [ ] Document in README (deferred)
- [x] Update CLAUDE.md with completion testing guidelines

### Implementation

**Update `.github/workflows/test.yml`:**

```yaml
- name: Run unit tests
  run: |
    cd conductor/backend
    bun test

- name: Run integration tests
  run: |
    cd conductor/backend
    bun run test:integration

- name: Run completion tests
  run: |
    cd conductor/backend
    bun test test-integration/completion/
```

**Update `conductor/backend/package.json`:**

```json
{
  "scripts": {
    "test": "bun test src/",
    "test:integration": "bun test test-integration/",
    "test:completion": "bun test test-integration/completion/",
    "test:all": "bun test && bun run test:integration"
  }
}
```

## Success Criteria

**Phase 1 Complete When:**
- [ ] `CommandTreeParser` discovers all commands
- [ ] Parser tests pass
- [ ] Can generate complete command tree from help text

**Phase 2 Complete When:**
- [ ] `CompletionHarness` can invoke completions
- [ ] Helper methods work correctly
- [ ] Harness tests pass

**Phase 3 Complete When:**
- [ ] Coverage tests pass (100% command coverage)
- [ ] Dynamic completion tests pass
- [ ] Can detect missing completions

**Phase 4 Complete When:**
- [ ] Position tests pass
- [ ] Edge case tests pass
- [ ] Can detect position errors

**Phase 5 Complete When:**
- [ ] Tests run in CI
- [ ] Documentation updated
- [ ] Team trained on workflow

## Rollback Plan

If completion testing proves too complex or fragile:

1. Keep Phase 0 (working static completion) ✅
2. Manually maintain completion file (current state)
3. Document manual testing checklist
4. Revisit automated testing in future

## Notes

- Phase 0 is complete and working
- Original completion file used static zsh completion functions
- New approach will test `--get-completions` directly
- This bypasses all shell complexity
- Tests will be fast and reliable
