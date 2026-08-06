import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  E2eBusyError,
  type LockHolder,
  acquireRunLock,
  clearLock,
  lockStatus,
  markKept,
  readHolder,
  releaseRunLock,
} from './run-lock';

// Isolate every test on its own lock file (machine-global path is overridable).
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'e2e-lock-'));
  process.env.CELILO_E2E_LOCK_PATH = join(dir, 'run.lock');
});

afterEach(() => {
  clearLock();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.CELILO_E2E_LOCK_PATH;
});

function writeRawHolder(h: Partial<LockHolder>): void {
  const full: LockHolder = {
    pid: 123,
    hostname: hostname(),
    session: 'other',
    test: 'foo',
    runId: 'r',
    startedAt: new Date().toISOString(),
    beatAt: Date.now(),
    state: 'running',
    ...h,
  };
  writeFileSync(process.env.CELILO_E2E_LOCK_PATH as string, JSON.stringify(full));
}

test('acquire writes a holder for this process; release removes it', () => {
  acquireRunLock({ test: 'mytest', runId: 'run-1' });
  const h = readHolder();
  expect(h?.pid).toBe(process.pid);
  expect(h?.test).toBe('mytest');
  expect(lockStatus().free).toBe(false);

  releaseRunLock();
  expect(readHolder()).toBeNull();
  expect(lockStatus().free).toBe(true);
});

test('a live holder makes a second acquire throw E2eBusyError', () => {
  acquireRunLock({ test: 't1', runId: 'r1' });
  // The on-disk holder is us (a live pid) → busy.
  expect(() => acquireRunLock({ test: 't2', runId: 'r2' })).toThrow(E2eBusyError);
  releaseRunLock();
});

test('a dead-pid holder on the same host is stale and reclaimed', () => {
  // 2e9 is far above any real pid → process.kill(pid, 0) throws ESRCH → dead.
  writeRawHolder({ pid: 2_000_000_000 });
  expect(lockStatus().free).toBe(true); // stale → reported free

  acquireRunLock({ test: 'reclaimer', runId: 'r' }); // reclaims the stale lock
  expect(readHolder()?.pid).toBe(process.pid);
  releaseRunLock();
});

test('--keep leaves a kept lock that survives release and blocks the next run', () => {
  acquireRunLock({ test: 'kept-test', runId: 'r' });
  markKept();
  releaseRunLock();

  const h = readHolder();
  expect(h?.state).toBe('kept');
  expect(lockStatus().free).toBe(false); // kept is never stale

  // A plain run is refused...
  expect(() => acquireRunLock({ test: 'next', runId: 'r2' })).toThrow(E2eBusyError);
  // ...but a --reuse run (allowKept) takes it over.
  acquireRunLock({ test: 'reuse', runId: 'r3', allowKept: true });
  expect(readHolder()?.pid).toBe(process.pid);
  releaseRunLock();
});

test('clearLock frees a kept lock (the `cele2e release` path)', () => {
  writeRawHolder({ state: 'kept', pid: 2_000_000_000 });
  expect(lockStatus().free).toBe(false);
  expect(clearLock()).toBe(true);
  expect(existsSync(process.env.CELILO_E2E_LOCK_PATH as string)).toBe(false);
  expect(lockStatus().free).toBe(true);
});

test('a corrupt lock file is reclaimed, not fatal', () => {
  writeFileSync(process.env.CELILO_E2E_LOCK_PATH as string, 'not json{');
  expect(readHolder()).toBeNull();
  acquireRunLock({ test: 'survivor', runId: 'r' });
  expect(readHolder()?.pid).toBe(process.pid);
  releaseRunLock();
});
