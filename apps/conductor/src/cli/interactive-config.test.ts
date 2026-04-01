/**
 * Interactive Config Tests
 * Tests for interactive configuration collection
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { type DbClient, createDbClient } from '../db/client';
import { runMigrations } from '../db/migrate';
import { modules } from '../db/schema';
import type { VariableDeclare } from '../manifest/schema';

// Mock the prompts module
vi.mock('./prompts', () => ({
  conductorIntro: vi.fn(),
  promptText: vi.fn(),
  promptPassword: vi.fn(),
  promptConfirm: vi.fn(),
}));

import { promptForMissingConfig } from './interactive-config';
import * as prompts from './prompts';

describe('promptForMissingConfig', () => {
  let db: DbClient;
  let testDbPath: string;
  let testDir: string;

  beforeEach(async () => {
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

    // Reset all mocks
    vi.clearAllMocks();
  });

  afterEach(() => {
    db.$client.close();
    try {
      rmSync(testDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup errors
    }
    vi.clearAllMocks();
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

    // Mock promptText to return a value
    // biome-ignore lint/suspicious/noExplicitAny: vitest mock requires any for type casting
    (prompts.promptText as any).mockResolvedValue('test-host');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(prompts.conductorIntro).toHaveBeenCalledWith('🔧 Configuration needed for test-module');
    expect(prompts.promptText).toHaveBeenCalledWith({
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

    // Mock promptText to return a value (secrets use regular text prompts)
    // biome-ignore lint/suspicious/noExplicitAny: vitest mock requires any for type casting
    (prompts.promptText as any).mockResolvedValue('secret-token-123');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(prompts.promptText).toHaveBeenCalledWith({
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

    // biome-ignore lint/suspicious/noExplicitAny: vitest mock requires any for type casting
    (prompts.promptText as any).mockResolvedValueOnce('test-host').mockResolvedValueOnce('8080');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(prompts.promptText).toHaveBeenCalledTimes(2);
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

    // Mock promptText to throw an error
    // biome-ignore lint/suspicious/noExplicitAny: vitest mock requires any for type casting
    (prompts.promptText as any).mockRejectedValue(new Error('User cancelled'));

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

    // biome-ignore lint/suspicious/noExplicitAny: vitest mock requires any for type casting
    (prompts.promptText as any).mockResolvedValue('9090');

    const result = await promptForMissingConfig('test-module', missingVars, db);

    expect(result).toBe(true);
    expect(prompts.promptText).toHaveBeenCalledWith({
      message: 'port',
      placeholder: '8080',
      validate: undefined, // Not required
    });
  });
});
