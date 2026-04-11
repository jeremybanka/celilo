/**
 * Interactive Config Tests
 * Tests for interactive configuration collection
 */

import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DbClient, createDbClient } from '../db/client';
import { runMigrations } from '../db/migrate';
import { modules } from '../db/schema';
import type { VariableDeclare } from '../manifest/schema';

// Stable mock references — referenced by name in tests so we can call
// .mockResolvedValue() etc. on them. Created BEFORE mock.module so the
// factory closure captures the same instances we use in tests.
const promptTextMock = mock(() => Promise.resolve('default'));
const promptPasswordMock = mock(() => Promise.resolve('default'));
const promptConfirmMock = mock(() => Promise.resolve(true));
const conductorIntroMock = mock(() => undefined);

// Install module mock BEFORE dynamically importing the SUT.
// bun:test's mock.module is a runtime call (no hoisting), so the order
// matters: anything that imports './prompts' AFTER this call gets the mock.
mock.module('./prompts', () => ({
  conductorIntro: conductorIntroMock,
  promptText: promptTextMock,
  promptPassword: promptPasswordMock,
  promptConfirm: promptConfirmMock,
}));

// Dynamic import after the mock is installed.
const { promptForMissingConfig } = await import('./interactive-config');

describe('promptForMissingConfig', () => {
  let db: DbClient;
  let testDbPath: string;
  let testDir: string;

  beforeEach(async () => {
    // Reset all mocks
    promptTextMock.mockClear();
    promptPasswordMock.mockClear();
    promptConfirmMock.mockClear();
    conductorIntroMock.mockClear();

    // Create temp directory for test database
    testDir = mkdtempSync(join(tmpdir(), 'conductor-test-'));
    testDbPath = join(testDir, 'test.db');

    // Set environment variable for database path
    process.env.CONDUCTOR_DB_PATH = testDbPath;

    // Run migrations (creates the database)
    await runMigrations(testDbPath);

    // Get database client
    db = createDbClient({ path: testDbPath });

    // Create test module
    db.insert(modules)
      .values({
        id: 'test-module',
        name: 'Test Module',
        version: '1.0.0',
        sourcePath: '/tmp/test-module',
        importedAt: new Date(),
        manifestData: {
          apiVersion: '1.0.0',
          kind: 'module',
          metadata: { name: 'test-module', version: '1.0.0' },
        },
      })
      .run();
  });

  afterEach(() => {
    db.$client.close();
    try {
      rmSync(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
  });

  test('prompts for text variables', async () => {
    const missingVars: VariableDeclare[] = [
      {
        name: 'hostname',
        type: 'string',
        source: 'user',
        description: 'Container hostname',
        required: true,
      },
    ];

    promptTextMock.mockResolvedValue('test-host');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(conductorIntroMock).toHaveBeenCalledWith('🔧 Configuration needed for test-module');
    expect(promptTextMock).toHaveBeenCalledWith({
      message: 'hostname',
      placeholder: 'Container hostname',
      validate: expect.any(Function),
    });
  });

  test('prompts for secret variables with text prompt', async () => {
    const missingVars: VariableDeclare[] = [
      {
        name: 'api_token',
        type: 'string',
        source: 'user',
        description: 'API access token',
        required: true,
      },
    ];

    promptTextMock.mockResolvedValue('secret-token-123');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(promptTextMock).toHaveBeenCalledWith({
      message: 'api_token',
      placeholder: 'API access token',
      validate: expect.any(Function),
    });
  });

  test('handles multiple variables', async () => {
    const missingVars: VariableDeclare[] = [
      {
        name: 'hostname',
        type: 'string',
        source: 'user',
        description: 'Container hostname',
        required: true,
      },
      {
        name: 'port',
        type: 'number',
        source: 'user',
        description: 'Service port',
        required: true,
      },
    ];

    promptTextMock.mockResolvedValueOnce('test-host').mockResolvedValueOnce('8080');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(promptTextMock).toHaveBeenCalledTimes(2);
  });

  test('returns false if prompt fails', async () => {
    const missingVars: VariableDeclare[] = [
      {
        name: 'hostname',
        type: 'string',
        source: 'user',
        description: 'Container hostname',
        required: true,
      },
    ];

    promptTextMock.mockRejectedValue(new Error('User cancelled'));

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(false);
  });

  test('uses default value as placeholder', async () => {
    const missingVars: VariableDeclare[] = [
      {
        name: 'port',
        type: 'number',
        source: 'user',
        description: 'Service port',
        required: false,
        default: 8080,
      },
    ];

    promptTextMock.mockResolvedValue('9090');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(promptTextMock).toHaveBeenCalledWith({
      message: 'port',
      placeholder: '8080',
      validate: undefined, // Not required
    });
  });
});
