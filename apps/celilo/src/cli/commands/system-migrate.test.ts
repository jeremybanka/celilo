import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { closeDb } from '../../db/client';
import { handleSystemMigrate } from './system-migrate';

describe('handleSystemMigrate', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sysmig-'));
    process.env.CELILO_DB_PATH = join(dir, 'celilo.db');
  });
  afterEach(() => {
    closeDb();
    process.env.CELILO_DB_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('reports a fresh/current DB as up to date with the full schema', async () => {
    const result = await handleSystemMigrate();
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.message).toContain('up to date');
      expect(result.message).toContain('tables');
    }
  });

  it('is idempotent — a second run is also clean', async () => {
    (await handleSystemMigrate()).success;
    closeDb();
    const second = await handleSystemMigrate();
    expect(second.success).toBe(true);
  });
});
