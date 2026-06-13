/**
 * Unit tests for the DNS registration ledger
 * (designs/DISPATCHER_DAEMON_AND_TIMER_EVENTS.md B2): upsert semantics,
 * the registerHost recording wrapper (success-only), refresh stamping,
 * and FK-cascade cleanup when a module is removed.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DnsRegistrarCapability } from '@celilo/capabilities';
import { eq } from 'drizzle-orm';
import { type DbClient, getDb } from '../db/client';
import { modules } from '../db/schema';
import {
  listDnsRegistrations,
  recordDnsRegistration,
  stampDnsRegistrationsRefreshed,
  withDnsRegistrationLedger,
} from './dns-registrations';

describe('dns_registrations ledger', () => {
  let tempDir: string;
  let db: DbClient;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-dnsreg-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    db = getDb();
    for (const id of ['namecheap', 'caddy']) {
      db.insert(modules)
        .values({
          id,
          name: id,
          sourcePath: join(tempDir, id),
          version: '1.0.0',
          manifestData: { celilo_contract: '1.0', id, name: id, version: '1.0.0' },
        })
        .run();
    }
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
  });

  test('record + list roundtrip; upsert replaces ip and consumer', () => {
    recordDnsRegistration(db, {
      providerModuleId: 'namecheap',
      consumerModuleId: 'caddy',
      fqdn: 'www.example.net',
      ip: '198.51.100.7',
    });
    recordDnsRegistration(db, {
      providerModuleId: 'namecheap',
      consumerModuleId: 'caddy',
      fqdn: 'www.example.net',
      ip: '198.51.100.8',
    });

    const rows = listDnsRegistrations(db, { providerModuleId: 'namecheap' });
    expect(rows.length).toBe(1);
    expect(rows[0].fqdn).toBe('www.example.net');
    expect(rows[0].ip).toBe('198.51.100.8');
    expect(rows[0].consumerModuleId).toBe('caddy');
    expect(rows[0].refreshedAt).toBeNull();
  });

  test('stampDnsRegistrationsRefreshed sets refreshedAt for the provider', () => {
    recordDnsRegistration(db, {
      providerModuleId: 'namecheap',
      consumerModuleId: 'caddy',
      fqdn: 'git.example.net',
      ip: null,
    });
    stampDnsRegistrationsRefreshed(db, 'namecheap');
    const [row] = listDnsRegistrations(db, { providerModuleId: 'namecheap' });
    expect(row.refreshedAt).not.toBeNull();
  });

  test('rows die with the consumer module (FK cascade)', () => {
    recordDnsRegistration(db, {
      providerModuleId: 'namecheap',
      consumerModuleId: 'caddy',
      fqdn: 'www.example.net',
      ip: '198.51.100.7',
    });
    db.delete(modules).where(eq(modules.id, 'caddy')).run();
    expect(listDnsRegistrations(db).length).toBe(0);
  });

  test('withDnsRegistrationLedger records successes only', async () => {
    const calls: string[] = [];
    const fake: DnsRegistrarCapability = {
      async registerHost(request) {
        calls.push(request.fqdn);
        const success = !request.fqdn.startsWith('fail.');
        return { success, outputs: {}, duration: 1 };
      },
    };
    const wrapped = withDnsRegistrationLedger(fake, {
      db,
      providerModuleId: 'namecheap',
      consumerModuleId: 'caddy',
    });

    await wrapped.registerHost({ fqdn: 'www.example.net', ip: '198.51.100.7' });
    await wrapped.registerHost({ fqdn: 'fail.example.net', ip: '198.51.100.7' });
    await wrapped.registerHost({ fqdn: 'auto.example.net' });

    expect(calls.length).toBe(3);
    const rows = listDnsRegistrations(db);
    const fqdns = rows.map((r) => r.fqdn).sort();
    expect(fqdns).toEqual(['auto.example.net', 'www.example.net']);
    const auto = rows.find((r) => r.fqdn === 'auto.example.net');
    expect(auto?.ip).toBeNull();
  });
});
