/**
 * Unit tests for the event-driven internal-DNS registration logic (D5).
 * The dns_internal capability is injected as a recording stub, so these
 * exercise the orchestration (zone fan-out, backfill, no-ops) without the
 * disk-backed capability loader.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DnsInternalCapability } from '@celilo/capabilities';
import { type DbClient, closeDb, createDbClient } from '../db/client';
import { createCapturingLogger } from '../hooks/logger';
import {
  handleSystemCreated,
  handleSystemDestroyed,
  resolveManagedZones,
} from './internal-dns-register';

/** log() returns { logger, messages }; we just want the logger. */
const log = () => createCapturingLogger().logger;

let testDir: string;
let db: DbClient;

interface RecordedCall {
  op: 'register' | 'delete';
  host: string;
  value: string;
}

/** A dns_internal stub that records every register/delete call. */
function recordingDns(): { cap: DnsInternalCapability; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const cap: DnsInternalCapability = {
    async registerRecord(req) {
      calls.push({ op: 'register', host: req.host, value: req.value });
    },
    async deleteRecord(req) {
      calls.push({ op: 'delete', host: req.host, value: req.value });
    },
  };
  return { cap, calls };
}

function insertModule(id: string): void {
  db.$client
    .prepare(
      'INSERT INTO modules (id, name, version, state, manifest_data, source_path) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(id, id, '1.0.0', 'INSTALLED', '{}', `/tmp/${id}`);
}

function setConfig(moduleId: string, key: string, value: string): void {
  db.$client
    .prepare('INSERT INTO module_configs (module_id, key, value, value_json) VALUES (?, ?, ?, ?)')
    .run(moduleId, key, value, JSON.stringify(value));
}

function setSystemConfig(key: string, value: string): void {
  db.$client.prepare('INSERT INTO system_config (key, value) VALUES (?, ?)').run(key, value);
}

/** Register a capability row with a static (non-computed) data blob. */
function registerCapability(moduleId: string, name: string, data: Record<string, unknown>): void {
  db.$client
    .prepare(
      'INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES (?, ?, ?, ?, unixepoch())',
    )
    .run(moduleId, name, '1.0.0', JSON.stringify(data));
}

beforeEach(() => {
  testDir = mkdtempSync(join(tmpdir(), 'celilo-idns-'));
  db = createDbClient({ path: join(testDir, 'test.db') });
});

afterEach(() => {
  closeDb();
  rmSync(testDir, { recursive: true, force: true });
});

describe('resolveManagedZones', () => {
  test('returns empty when nothing configured', async () => {
    const zones = await resolveManagedZones(db, log());
    expect(zones).toEqual([]);
  });

  test('includes primary_domain when set', async () => {
    setSystemConfig('primary_domain', 'example.net');
    const zones = await resolveManagedZones(db, log());
    expect(zones).toEqual(['example.net']);
  });

  test('unions primary_domain with a static registrar domain_list, deduped', async () => {
    setSystemConfig('primary_domain', 'example.net');
    insertModule('namecheap');
    // Static (already-evaluated) domain_list — resolveManagedZones reads it
    // through buildResolutionContext, which passes plain arrays through.
    registerCapability('namecheap', 'dns_registrar', {
      provider: 'namecheap',
      domain_list: ['example.net', 'celilo.computer'],
    });
    const zones = await resolveManagedZones(db, log());
    expect(zones).toEqual(['example.net', 'celilo.computer']);
  });
});

describe('handleSystemCreated', () => {
  test('registers the host in EVERY managed zone (D3)', async () => {
    setSystemConfig('primary_domain', 'example.net');
    insertModule('namecheap');
    insertModule('technitium');
    registerCapability('namecheap', 'dns_registrar', {
      domain_list: ['example.net', 'celilo.computer'],
    });
    const { cap, calls } = recordingDns();

    await handleSystemCreated(
      { module: 'caddy', hostname: 'www', targetIp: '10.0.10.10' },
      db,
      log(),
      cap,
    );

    expect(calls.map((c) => c.host).sort()).toEqual(['www.celilo.computer', 'www.example.net']);
    expect(calls.every((c) => c.op === 'register' && c.value === '10.0.10.10')).toBe(true);
  });

  test('no-op when no dns_internal provider (null capability)', async () => {
    setSystemConfig('primary_domain', 'example.net');
    await handleSystemCreated(
      { module: 'caddy', hostname: 'www', targetIp: '10.0.10.10' },
      db,
      log(),
      null,
    );
    // nothing to assert beyond "did not throw"; null cap means skip
  });

  test('no-op when no managed zones', async () => {
    const { cap, calls } = recordingDns();
    await handleSystemCreated(
      { module: 'caddy', hostname: 'www', targetIp: '10.0.10.10' },
      db,
      log(),
      cap,
    );
    expect(calls).toEqual([]);
  });

  test('provider self-deploy backfills all other deployed modules', async () => {
    setSystemConfig('primary_domain', 'example.net');
    // technitium IS the dns_internal provider.
    insertModule('technitium');
    registerCapability('technitium', 'dns_internal', { server: {} });
    // Two pre-existing modules with host/ip.
    insertModule('caddy');
    setConfig('caddy', 'hostname', 'www');
    setConfig('caddy', 'target_ip', '10.0.10.10/24');
    insertModule('lunacycle');
    setConfig('lunacycle', 'hostname', 'lunacycle');
    setConfig('lunacycle', 'target_ip', '10.0.20.11/24');
    setConfig('technitium', 'hostname', 'dns-int');
    setConfig('technitium', 'target_ip', '192.168.0.53/24');

    const { cap, calls } = recordingDns();

    // The provider's own system.created fires.
    await handleSystemCreated(
      { module: 'technitium', hostname: 'dns-int', targetIp: '192.168.0.53' },
      db,
      log(),
      cap,
    );

    const hosts = calls.map((c) => c.host).sort();
    // self + both backfilled modules, each in the one managed zone
    expect(hosts).toEqual([
      'dns-int.example.net',
      'lunacycle.example.net',
      'www.example.net',
    ]);
  });
});

describe('handleSystemDestroyed', () => {
  test('deregisters the host from every managed zone', async () => {
    setSystemConfig('primary_domain', 'example.net');
    insertModule('namecheap');
    registerCapability('namecheap', 'dns_registrar', {
      domain_list: ['example.net', 'celilo.computer'],
    });
    const { cap, calls } = recordingDns();

    await handleSystemDestroyed(
      { module: 'caddy', hostname: 'www', targetIp: '10.0.10.10' },
      db,
      log(),
      cap,
    );

    expect(calls.map((c) => c.host).sort()).toEqual(['www.celilo.computer', 'www.example.net']);
    expect(calls.every((c) => c.op === 'delete')).toBe(true);
  });
});
