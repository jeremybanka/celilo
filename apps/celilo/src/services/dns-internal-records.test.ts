import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DnsRecordRequest } from '@celilo/capabilities';
import type { DbClient } from '../db/client';
import { modules } from '../db/schema';
import { setupTestDatabase } from '../test-utils/setup-test-db';
import {
  listDnsInternalRecords,
  recordDnsInternalRecord,
  removeDnsInternalRecord,
  withDnsInternalLedger,
} from './dns-internal-records';

describe('dns-internal-records ledger', () => {
  let dir: string;
  let dbPath: string;
  let db: DbClient;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'dns-int-'));
    dbPath = join(dir, 'celilo.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);
    // FK targets: provider + consumer modules.
    for (const id of ['technitium', 'forgejo']) {
      db.insert(modules)
        .values({
          id,
          name: id,
          version: '1.0.0',
          state: 'VERIFIED',
          manifestData: {},
          sourcePath: `/src/${id}`,
        })
        .run();
    }
  });
  afterEach(() => {
    db.$client.close();
    process.env.CELILO_DB_PATH = undefined;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  const ctx = () => ({ db, providerModuleId: 'technitium', consumerModuleId: 'forgejo' });

  it('records, lists, and upserts by (provider, host)', () => {
    recordDnsInternalRecord(db, { ...ctx(), host: 'git-ssh.x', ip: '10.0.20.14' });
    let rows = listDnsInternalRecords(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].ip).toBe('10.0.20.14');

    // Same (provider, host) updates in place — the natIp fix re-registering.
    recordDnsInternalRecord(db, { ...ctx(), host: 'git-ssh.x', ip: '192.168.0.253' });
    rows = listDnsInternalRecords(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].ip).toBe('192.168.0.253');
  });

  it('removes a record by (provider, host)', () => {
    recordDnsInternalRecord(db, { ...ctx(), host: 'a.x', ip: '1.1.1.1' });
    recordDnsInternalRecord(db, { ...ctx(), host: 'b.x', ip: '2.2.2.2' });
    removeDnsInternalRecord(db, { providerModuleId: 'technitium', host: 'a.x' });
    const rows = listDnsInternalRecords(db);
    expect(rows.map((r) => r.host)).toEqual(['b.x']);
  });

  describe('withDnsInternalLedger', () => {
    function fakeProvider() {
      const calls: Array<['register' | 'delete', DnsRecordRequest]> = [];
      const iface = {
        async registerRecord(req: DnsRecordRequest) {
          calls.push(['register', req]);
        },
        async deleteRecord(req: DnsRecordRequest) {
          calls.push(['delete', req]);
        },
      };
      return { iface, calls };
    }

    it('records A-record registrations and passes the call through', async () => {
      const { iface, calls } = fakeProvider();
      const wrapped = withDnsInternalLedger(iface, ctx());
      await wrapped.registerRecord({ host: 'git-ssh.x', type: 'A', value: '192.168.0.253' });
      expect(calls).toHaveLength(1); // underlying provider still called
      const rows = listDnsInternalRecords(db);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ host: 'git-ssh.x', ip: '192.168.0.253' });
    });

    it('does NOT ledger non-A records', async () => {
      const { iface } = fakeProvider();
      const wrapped = withDnsInternalLedger(iface, ctx());
      await wrapped.registerRecord({ host: 'mail.x', type: 'MX', value: 'mx.x' });
      expect(listDnsInternalRecords(db)).toHaveLength(0);
    });

    it('removes the ledger row on A-record delete', async () => {
      const { iface } = fakeProvider();
      const wrapped = withDnsInternalLedger(iface, ctx());
      await wrapped.registerRecord({ host: 'git-ssh.x', type: 'A', value: '192.168.0.253' });
      await wrapped.deleteRecord({ host: 'git-ssh.x', type: 'A', value: '192.168.0.253' });
      expect(listDnsInternalRecords(db)).toHaveLength(0);
    });

    it('does not write the ledger if the underlying register throws', async () => {
      const iface = {
        async registerRecord(): Promise<void> {
          throw new Error('resolver down');
        },
        async deleteRecord(): Promise<void> {},
      };
      const wrapped = withDnsInternalLedger(iface, ctx());
      await expect(
        wrapped.registerRecord({ host: 'git-ssh.x', type: 'A', value: '1.2.3.4' }),
      ).rejects.toThrow('resolver down');
      expect(listDnsInternalRecords(db)).toHaveLength(0);
    });
  });
});
