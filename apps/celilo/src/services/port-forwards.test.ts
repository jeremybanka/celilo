import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PortForwardStore } from '@celilo/capabilities';
import type { DbClient } from '../db/client';
import { setupTestDatabase } from '../test-utils/setup-test-db';
import { buildPortForwardStore } from './port-forwards';

const FW = '192.168.0.254';

describe('port-forward store', () => {
  let dir: string;
  let db: DbClient;
  let store: PortForwardStore;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pf-'));
    const dbPath = join(dir, 'celilo.db');
    process.env.CELILO_DB_PATH = dbPath;
    db = await setupTestDatabase(dbPath);
    store = buildPortForwardStore(db);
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

  it('adds and lists forwards for a firewall', () => {
    store.add(FW, { internalIp: '10.0.20.5', port: 443, protocol: 'TCP', description: 'caddy' });
    store.add(FW, {
      internalIp: '10.0.20.42',
      port: 2222,
      protocol: 'TCP',
      description: 'forgejo',
    });
    const forwards = store.list(FW);
    expect(forwards).toHaveLength(2);
    expect(forwards.map((f) => f.port).sort((a, b) => a - b)).toEqual([443, 2222]);
  });

  it('add is an idempotent upsert — same tuple → one row, description updated', () => {
    store.add(FW, { internalIp: '10.0.20.5', port: 443, protocol: 'TCP', description: 'v1' });
    store.add(FW, { internalIp: '10.0.20.5', port: 443, protocol: 'TCP', description: 'v2' });
    const forwards = store.list(FW);
    expect(forwards).toHaveLength(1);
    expect(forwards[0].description).toBe('v2');
  });

  it('scopes forwards by firewallIp', () => {
    store.add(FW, { internalIp: '10.0.20.5', port: 443, protocol: 'TCP', description: 'a' });
    store.add('10.0.30.254', {
      internalIp: '10.0.30.5',
      port: 53,
      protocol: 'UDP',
      description: 'b',
    });
    expect(store.list(FW)).toHaveLength(1);
    expect(store.list('10.0.30.254')).toHaveLength(1);
  });

  it('remove deletes exactly the tuple and leaves others', () => {
    store.add(FW, { internalIp: '10.0.20.5', port: 443, protocol: 'TCP', description: 'x' });
    store.add(FW, { internalIp: '10.0.20.5', port: 80, protocol: 'TCP', description: 'y' });
    store.remove(FW, '10.0.20.5', 443, 'TCP');
    const forwards = store.list(FW);
    expect(forwards).toHaveLength(1);
    expect(forwards[0].port).toBe(80);
  });

  it('ingressIp forwards are distinct from the public (NULL) ones', () => {
    store.add(FW, { internalIp: '10.0.20.5', port: 53, protocol: 'UDP', description: 'public' });
    store.add(FW, {
      internalIp: '10.0.20.5',
      port: 53,
      protocol: 'UDP',
      ingressIp: '10.0.10.53',
      description: 'ingress',
    });
    expect(store.list(FW)).toHaveLength(2);
    // removing the public (NULL-ingress) one leaves the ingress one intact
    store.remove(FW, '10.0.20.5', 53, 'UDP');
    const forwards = store.list(FW);
    expect(forwards).toHaveLength(1);
    expect(forwards[0].ingressIp).toBe('10.0.10.53');
  });
});
