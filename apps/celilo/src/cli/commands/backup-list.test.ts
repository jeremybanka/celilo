/**
 * The per-module recovery summary under `celilo backup list`.
 *
 * The listing itself is a log of attempts, and on celilo-mgr a column of
 * `✗ 0 B` rows on a tidy hourly rhythm was true for a day while forgejo had no
 * usable backup at all (celilo#685). These assert the two facts that column
 * structurally cannot carry: `never`, and how much has failed since.
 */

import { describe, expect, test } from 'bun:test';
import type { Backup } from '../../db/schema';
import { backedUpModuleIds, lastSuccessSummaryLines } from './backup-list';

const NOW = Date.UTC(2026, 7, 13, 12, 0, 0);
const ago = (ms: number) => new Date(NOW - ms);
const HOUR = 60 * 60 * 1000;

function backup(partial: Partial<Backup>): Backup {
  return { backupType: 'module_data', moduleId: 'forgejo', ...partial } as Backup;
}

describe('backedUpModuleIds', () => {
  test('deduplicates and sorts the modules a listing names', () => {
    expect(
      backedUpModuleIds([
        backup({ moduleId: 'forgejo' }),
        backup({ moduleId: 'authentik' }),
        backup({ moduleId: 'forgejo' }),
      ]),
    ).toEqual(['authentik', 'forgejo']);
  });

  test('ignores system backups, which have no module and no cadence', () => {
    expect(
      backedUpModuleIds([
        backup({ backupType: 'system_state', moduleId: null }),
        backup({ moduleId: 'forgejo' }),
      ]),
    ).toEqual(['forgejo']);
  });
});

describe('lastSuccessSummaryLines', () => {
  test('says never, out loud, when a module has never been captured', () => {
    // `signal` on celilo-mgr. A listing of its attempts shows rows on a
    // schedule; none of them is a backup.
    const [line] = lastSuccessSummaryLines(
      [{ moduleId: 'signal', lastSuccessAt: null, consecutiveFailures: 8 }],
      NOW,
    );
    expect(line).toContain('signal');
    expect(line).toContain('never');
    expect(line).toContain('8 failed attempts since');
  });

  test('reports how stale a real success is, with the failures since it', () => {
    const [line] = lastSuccessSummaryLines(
      [{ moduleId: 'forgejo', lastSuccessAt: ago(7 * 24 * HOUR), consecutiveFailures: 20 }],
      NOW,
    );
    // The existing relative formatter buckets 7 days as "last week".
    expect(line).toContain('last week');
    expect(line).toContain('20 failed attempts since');
  });

  test('a healthy module carries no failure clause at all', () => {
    const [line] = lastSuccessSummaryLines(
      [{ moduleId: 'authentik', lastSuccessAt: ago(3 * HOUR), consecutiveFailures: 0 }],
      NOW,
    );
    expect(line).toContain('3h ago');
    expect(line).not.toContain('failed');
  });

  test('counts one failure in the singular', () => {
    const [line] = lastSuccessSummaryLines(
      [{ moduleId: 'caddy', lastSuccessAt: ago(2 * HOUR), consecutiveFailures: 1 }],
      NOW,
    );
    expect(line).toContain('1 failed attempt since');
    expect(line).not.toContain('attempts');
  });
});
