/**
 * Recurrence gate for ISS-0069: `config set` must never accept an
 * infrastructure-managed key and then have the deploy silently override it.
 * Framework-managed (`source: infrastructure`) keys are rejected at set time;
 * operator-settable keys are honored.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type DbClient, getDb } from '../../db/client';
import { modules } from '../../db/schema';
import { handleModuleConfigSet } from './module-config';

describe('handleModuleConfigSet — infra-key contract (ISS-0069)', () => {
  let tempDir: string;
  let db: DbClient;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-module-config-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    db = getDb();
    db.insert(modules)
      .values({
        id: 'testmod',
        name: 'Test Module',
        sourcePath: tempDir,
        version: '1.0.0',
        manifestData: {
          variables: {
            owns: [
              { name: 'vmid', type: 'integer', source: 'infrastructure' },
              { name: 'target_node', type: 'string', source: 'infrastructure' },
              { name: 'app_port', type: 'integer' },
            ],
          },
        },
      })
      .run();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
  });

  test('rejects an infrastructure-managed key (no silent accept-then-override)', async () => {
    const result = await handleModuleConfigSet(['testmod', 'vmid', '203']);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('infrastructure-managed');
    }
  });

  test('rejects target_node and points at the real lever', async () => {
    const result = await handleModuleConfigSet(['testmod', 'target_node', 'node3']);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('not operator-settable');
    }
  });

  test('accepts a normal operator-settable key', async () => {
    const result = await handleModuleConfigSet(['testmod', 'app_port', '8080']);
    expect(result.success).toBe(true);
  });

  test('still rejects an undeclared key, and omits infra keys from the valid-keys hint', async () => {
    const result = await handleModuleConfigSet(['testmod', 'nope', 'x']);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error).toContain('Invalid config key');
      expect(result.error).toContain('app_port');
      expect(result.error).not.toContain('vmid'); // infra keys filtered from the hint
    }
  });
});
