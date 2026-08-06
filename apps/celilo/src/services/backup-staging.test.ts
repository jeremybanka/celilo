import { describe, expect, test } from 'bun:test';
import {
  type ReapStagingDeps,
  STAGING_PREFIX,
  STAGING_TTL_MS,
  type StagingOwner,
  reapOrphanedStaging,
  stagingDirFor,
} from './backup-staging';

const NOW = new Date('2026-08-06T12:00:00Z').getTime();

function deps(
  owners: Record<string, StagingOwner | null>,
  options: {
    dirs?: string[];
    runnablePids?: number[];
    unremovable?: string[];
  } = {},
): ReapStagingDeps & { removed: string[] } {
  const removed: string[] = [];
  return {
    removed,
    listStagingDirs: () => options.dirs ?? Object.keys(owners).map((id) => stagingDirFor(id)),
    lookupOwner: (id) => owners[id] ?? null,
    isPidRunnable: (pid) => (options.runnablePids ?? []).includes(pid),
    remove: (path) => {
      if (options.unremovable?.includes(path)) throw new Error('EACCES');
      removed.push(path);
    },
    now: () => NOW,
  };
}

function owner(over: Partial<StagingOwner> = {}): StagingOwner {
  return { status: 'in_progress', pid: 111, startedAt: new Date(NOW - 60_000), ...over };
}

describe('reapOrphanedStaging', () => {
  test('reclaims staging whose backup record no longer exists', () => {
    const d = deps({ 'gone-id': null });
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed).toHaveLength(1);
    expect(report.reclaimed[0]?.reason).toBe('record-absent');
    expect(d.removed).toEqual([stagingDirFor('gone-id')]);
  });

  test.each([['completed'], ['failed']])('reclaims staging for a %s record', (status) => {
    const d = deps({ 'done-id': owner({ status }) });
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed[0]?.reason).toBe('record-terminal');
    expect(d.removed).toEqual([stagingDirFor('done-id')]);
  });

  test('reclaims staging whose owning process is dead', () => {
    // in_progress, inside the TTL — only the liveness probe can tell.
    const d = deps({ 'dead-id': owner({ pid: 999 }) }, { runnablePids: [] });
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed[0]?.reason).toBe('process-dead');
    expect(d.removed).toEqual([stagingDirFor('dead-id')]);
  });

  // The one that must never regress: a running backup writing gigabytes into
  // its staging dir must survive a concurrent sweep.
  test('KEEPS staging owned by a live backup', () => {
    const d = deps({ 'live-id': owner({ pid: 111 }) }, { runnablePids: [111] });
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed).toHaveLength(0);
    expect(report.kept).toEqual([stagingDirFor('live-id')]);
    expect(d.removed).toEqual([]);
  });

  test('reclaims a record past the TTL even when its pid looks alive', () => {
    // Guards pid reuse: after the pid space wraps, a stale record's pid names
    // an unrelated live process and liveness alone would strand this forever.
    const d = deps(
      { 'stale-id': owner({ pid: 111, startedAt: new Date(NOW - STAGING_TTL_MS - 1) }) },
      { runnablePids: [111] },
    );
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed[0]?.reason).toBe('expired');
  });

  test('keeps a pid-less record until it expires, then reclaims it', () => {
    const fresh = deps({ 'old-fmt': owner({ pid: null }) });
    expect(reapOrphanedStaging(fresh).kept).toHaveLength(1);

    const expired = deps({
      'old-fmt': owner({ pid: null, startedAt: new Date(NOW - STAGING_TTL_MS - 1) }),
    });
    expect(reapOrphanedStaging(expired).reclaimed[0]?.reason).toBe('expired');
  });

  test('ignores directories that are not staging, rather than deleting them', () => {
    const d = deps(
      {},
      {
        dirs: [
          '/tmp/something-else',
          '/tmp/celilo-unrelated',
          `/tmp/${STAGING_PREFIX}`, // prefix with no record id
        ],
      },
    );
    const report = reapOrphanedStaging(d);

    expect(report.ignored).toHaveLength(3);
    expect(report.reclaimed).toHaveLength(0);
    expect(d.removed).toEqual([]);
  });

  test('an undeletable directory is reported as kept, not as reclaimed space', () => {
    const path = stagingDirFor('locked-id');
    const d = deps({ 'locked-id': null }, { unremovable: [path] });
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed).toHaveLength(0);
    expect(report.kept).toEqual([path]);
  });

  test('one undeletable directory does not stop the rest of the pass', () => {
    const locked = stagingDirFor('a-locked');
    const d = deps({ 'a-locked': null, 'b-orphan': null }, { unremovable: [locked] });
    const report = reapOrphanedStaging(d);

    expect(report.reclaimed.map((r) => r.recordId)).toEqual(['b-orphan']);
    expect(report.kept).toEqual([locked]);
  });
});
