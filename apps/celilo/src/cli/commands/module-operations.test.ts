import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { closeDb, getDb } from '../../db/client';
import { runMigrations } from '../../db/migrate';
import { moduleOperations } from '../../db/schema';
import { OPERATION_TTL_MS } from '../../services/module-operations';
import { handleModuleOperations } from './module-operations';

describe('celilo module operations', () => {
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'celilo-ops-cmd-test-'));
    process.env.CELILO_DB_PATH = join(dir, 'celilo.db');
    await runMigrations(process.env.CELILO_DB_PATH);
  });

  afterEach(() => {
    closeDb();
    process.env.CELILO_DB_PATH = undefined;
    rmSync(dir, { recursive: true, force: true });
  });

  function insert(id: string, pid: number, ageMs: number): void {
    getDb()
      .insert(moduleOperations)
      .values({
        id,
        moduleId: 'byoi',
        operation: 'deploy',
        status: 'in_progress',
        pid,
        startedAt: new Date(Date.now() - ageMs),
      })
      .run();
  }

  function statusOf(id: string): string | undefined {
    return getDb().select().from(moduleOperations).where(eq(moduleOperations.id, id)).get()?.status;
  }

  it('reports nothing to clear when the lock is genuinely held', () => {
    insert('live', process.pid, 60_000);

    const result = handleModuleOperations(['clear'], {});

    if (!result.success) throw new Error(`expected success, got: ${result.error}`);
    expect(result.message).toContain('still look genuinely in flight');
    expect(statusOf('live')).toBe('in_progress');
  });

  it('releases an expired row without touching a live one', () => {
    insert('expired', process.pid, OPERATION_TTL_MS + 60_000);
    insert('live', process.pid, 60_000);

    const result = handleModuleOperations(['clear'], {});

    expect(result.success).toBe(true);
    expect(statusOf('expired')).toBe('failed');
    expect(statusOf('live')).toBe('in_progress');
  });

  // The escape hatch's reason for existing: when liveness detection is wrong
  // — a recycled pid reads as perfectly healthy — refusing to clear would
  // recreate the outage the command exists to end.
  it('--all releases a row whose process is still alive', () => {
    insert('live', process.pid, 60_000);

    const result = handleModuleOperations(['clear'], { all: true });

    expect(result.success).toBe(true);
    expect(statusOf('live')).toBe('failed');
  });

  it('lists without mutating anything', () => {
    insert('expired', process.pid, OPERATION_TTL_MS + 60_000);

    const result = handleModuleOperations([], {});

    if (!result.success) throw new Error(`expected success, got: ${result.error}`);
    expect(result.message).toContain('1 abandoned');
    expect(statusOf('expired')).toBe('in_progress');
  });

  it('rejects an unknown action rather than silently listing', () => {
    const result = handleModuleOperations(['nuke'], {});
    if (result.success) throw new Error('expected an unknown action to fail');
    expect(result.error).toContain('Unknown action');
  });
});
