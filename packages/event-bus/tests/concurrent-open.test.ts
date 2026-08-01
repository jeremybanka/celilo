/**
 * Recurrence gate for #552: concurrent openers of a BRAND-NEW bus db must all
 * succeed. `applySchema` had TWO independent races on first creation.
 *
 *   1. THE SEED RACE — what this test actually catches. The old code read
 *      `schema_version` and inserted when it found no row. Two processes both
 *      saw none and both inserted, so the loser died with
 *      `UNIQUE constraint failed: schema_version.version`. Check-then-act, with
 *      a window spanning a SELECT and an INSERT.
 *
 *   2. THE WAL RACE — converting a rollback-journal db to WAL takes an
 *      exclusive lock, so the second opener got SQLITE_BUSY.
 *
 * BE HONEST ABOUT WHAT THIS PROVES. This test reproduces (1) reliably and does
 * NOT reproduce (2) on macOS — with the WAL fix reverted it still passed
 * repeatedly, because `bun` process startup jitter is far larger than the
 * conversion window, so the openers never collide inside it. (2) is evidenced
 * instead by the CI failure that started all this: a stack trace landing on the
 * `PRAGMA journal_mode = WAL` line itself, on Linux, under real runner load.
 *
 * Do not read a green here as proof that (2) is fixed. Treating it that way
 * would make this exactly the kind of gate #519 is about.
 *
 * It has to be multi-process either way: within one process the handle has
 * already seeded and converted, so both defects are invisible.
 */

import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCHEMA_MODULE = join(import.meta.dir, '..', 'src', 'schema.ts');
const OPENERS = 8;
const ROUNDS = 10;

function freshDbPath(): { dbPath: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'bus-concurrent-'));
  // The db file is deliberately NOT created — first creation is the only
  // moment either race is open, so a reused db would test nothing.
  return {
    dbPath: join(dir, 'events.db'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function spawnOpener(dbPath: string) {
  const script = `
    const { Database } = require('bun:sqlite');
    const { applySchema } = await import(${JSON.stringify(SCHEMA_MODULE)});
    const db = new Database(${JSON.stringify(dbPath)});
    applySchema(db);
    // Hold the handle briefly so the openers genuinely overlap rather than
    // politely queueing; without this the race is much harder to hit.
    Bun.sleepSync(50);
    db.close();
  `;
  return Bun.spawn(['bun', '-e', script], { stdout: 'pipe', stderr: 'pipe' });
}

test('concurrent openers of a fresh db all succeed', async () => {
  // ROUNDS matters. One round of 8 openers caught the restored seed race only
  // 5 times in 25 — a gate that misses 80% of the time is barely a gate. Each
  // round is an independent chance to collide, so 10 rounds takes detection
  // from ~20% to ~90% while costing about a second.
  const failures: string[] = [];

  for (let round = 0; round < ROUNDS; round++) {
    const { dbPath: freshDb, cleanup } = freshDbPath();
    const procs = Array.from({ length: OPENERS }, () => spawnOpener(freshDb));

    const results = await Promise.all(
      procs.map(async (p) => ({
        code: await p.exited,
        stderr: await new Response(p.stderr).text(),
      })),
    );

    for (const r of results.filter((r) => r.code !== 0)) {
      // Name the actual SQLite error rather than just a count, so a failure
      // says *why* instead of sending the next person back to the logs.
      failures.push(`round ${round}: ${r.stderr.trim().split('\n').slice(-6).join('\n')}`);
    }
    cleanup();
  }

  expect(failures.length === 0 ? 'all openers succeeded' : failures.join('\n---\n')).toBe(
    'all openers succeeded',
  );
});

test('the db really did end up in WAL mode', async () => {
  const { Database } = await import('bun:sqlite');
  const { applySchema } = await import('../src/schema');
  const { dbPath, cleanup } = freshDbPath();
  const db = new Database(dbPath);
  applySchema(db);
  const mode = db.query<{ journal_mode: string }, []>('PRAGMA journal_mode').get();
  db.close();
  cleanup();

  // Guards the retry loop against "succeeding" by quietly giving up on WAL.
  expect(mode?.journal_mode?.toLowerCase()).toBe('wal');
});

test('a second open of an EXISTING db is a no-op, not a re-seed', async () => {
  const { Database } = await import('bun:sqlite');
  const { applySchema, SCHEMA_VERSION } = await import('../src/schema');
  const { dbPath, cleanup } = freshDbPath();

  const first = new Database(dbPath);
  applySchema(first);
  first.close();

  const second = new Database(dbPath);
  applySchema(second); // must not throw on the now-populated schema_version
  const rows = second.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM schema_version').get();
  const version = second.query<{ version: number }, []>('SELECT version FROM schema_version').get();
  second.close();
  cleanup();

  // INSERT OR IGNORE must not have appended a duplicate row.
  expect(rows?.n).toBe(1);
  expect(version?.version).toBe(SCHEMA_VERSION);
});
