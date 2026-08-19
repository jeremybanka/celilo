import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { eq } from 'drizzle-orm';
import { type DbClient, createDbClient } from '../db/client';
import { capabilities, moduleConfigs, modules, systemConfig } from '../db/schema';
import { buildResolutionContext } from './context';

const TEST_DB_PATH = './test-lxc-nameserver.db';

/**
 * Coverage for the generate-time `lxc_nameserver` composition
 * (openspec/specs/lxc-dns-at-birth/spec.md): proxmox_lxc templates read `$self:lxc_nameserver`,
 * a space-separated primary/secondary list = internal dns_internal resolver
 * first (CIDR stripped), then the public dns.primary/dns.fallback resolvers;
 * public-only when no dns_internal provider is registered (bootstrap).
 */
describe('lxc_nameserver composition', () => {
  let db: DbClient;

  beforeEach(() => {
    db = createDbClient({ path: TEST_DB_PATH });
    db.insert(modules)
      .values({
        id: 'consumer',
        name: 'consumer',
        version: '1.0.0',
        manifestData: { requires: { system: { zone: 'app' } } },
        sourcePath: '/tmp/consumer',
      })
      .run();
    db.insert(moduleConfigs)
      .values({ moduleId: 'consumer', key: 'hostname', value: 'consumer', valueJson: '"consumer"' })
      .run();
    for (const [key, value] of [
      ['dns.primary', '1.1.1.1'],
      ['dns.fallback', '1.0.0.1,8.8.8.8'],
    ]) {
      db.insert(systemConfig).values({ key, value }).run();
    }
  });

  afterEach(async () => {
    db.$client.close();
    for (const suffix of ['', '-shm', '-wal']) {
      const p = `${TEST_DB_PATH}${suffix}`;
      if (existsSync(p)) await rm(p);
    }
  });

  function registerInternalDns(
    ip: string,
    extra: Record<string, unknown> = {},
  ): void {
    db.insert(modules)
      .values({
        id: 'dns-provider',
        name: 'dns-provider',
        version: '1.0.0',
        manifestData: {},
        sourcePath: '/tmp/dns',
      })
      .run();
    db.insert(capabilities)
      .values({
        moduleId: 'dns-provider',
        capabilityName: 'dns_internal',
        version: '1.0.0',
        data: { server: { ip }, ...extra },
      })
      .run();
  }

  test('internal resolver first (CIDR stripped) + public fallback', async () => {
    registerInternalDns('192.168.0.151/24');
    const ctx = await buildResolutionContext('consumer', db);
    expect(ctx.selfConfig.lxc_nameserver).toBe('192.168.0.151 1.1.1.1 1.0.0.1 8.8.8.8');
  });

  test('bootstrap: no dns_internal provider → public resolvers only', async () => {
    const ctx = await buildResolutionContext('consumer', db);
    expect(ctx.selfConfig.lxc_nameserver).toBe('1.1.1.1 1.0.0.1 8.8.8.8');
  });

  test('already-bare internal IP is passed through unchanged', async () => {
    registerInternalDns('10.0.20.30');
    const ctx = await buildResolutionContext('consumer', db);
    expect(ctx.selfConfig.lxc_nameserver).toBe('10.0.20.30 1.1.1.1 1.0.0.1 8.8.8.8');
  });

  test('protected-zone LXC uses primary dmz address and secondary dmz ingress only', async () => {
    registerInternalDns('10.77.30.10/24', {
      server: { ip: '10.77.30.10/24', internal_ip: '10.77.20.10' },
      secondary: { ip: '10.77.20.11', dmz_ip: '10.77.30.11' },
    });
    const ctx = await buildResolutionContext('consumer', db);
    expect(ctx.selfConfig.lxc_nameserver).toBe('10.77.30.10 10.77.30.11');
  });

  test('internal-zone LXC uses internal primary ingress and secondary native address only', async () => {
    db.update(modules)
      .set({ manifestData: { requires: { system: { zone: 'internal' } } } })
      .where(eq(modules.id, 'consumer'))
      .run();
    registerInternalDns('10.77.30.10/24', {
      server: { ip: '10.77.30.10/24', internal_ip: '10.77.20.10' },
      secondary: { ip: '10.77.20.11', dmz_ip: '10.77.30.11' },
    });
    const ctx = await buildResolutionContext('consumer', db);
    expect(ctx.selfConfig.lxc_nameserver).toBe('10.77.20.10 10.77.20.11');
  });
});
