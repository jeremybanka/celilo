import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { type DbClient, createDbClient } from '../db/client';
import {
  containerServices,
  machines,
  moduleConfigs,
  moduleInfrastructure,
  moduleSystems,
  modules,
} from '../db/schema';
import { backfillModuleSystems, getModuleSystems } from './deployed-systems';

const TEST_DB_PATH = './test-deployed-systems.db';

/**
 * Coverage for the one-time `module_systems` upgrade backfill
 * (v2/MODULE_SYSTEMS_ADDRESSING.md): a deployment created before 0007 has its
 * host data in module_configs / ip_allocations / module_infrastructure but an
 * empty module_systems, and the refactored hooks resolve to no system. The
 * backfill reconstructs it. Mirrors the real turnip prod state (caddy etc.:
 * proxmox container_service, target_ip with /24, vmid in module_configs).
 */
const SERVICE_ID = 'svc-proxmox';

function ensureProxmoxService(db: DbClient): void {
  if (
    db
      .select()
      .from(containerServices)
      .all()
      .some((s) => s.id === SERVICE_ID)
  )
    return;
  db.insert(containerServices)
    .values({
      id: SERVICE_ID,
      serviceId: SERVICE_ID,
      name: 'Proxmox',
      providerName: 'proxmox',
      zones: ['dmz', 'app', 'internal'] as Array<
        'internal' | 'dmz' | 'app' | 'secure' | 'external'
      >,
      apiCredentialsEncrypted: JSON.stringify({ encryptedValue: '', iv: '', authTag: '' }),
      providerConfig: { default_target_node: 'pve', lxc_template: 't', storage: 's' },
      verified: true,
    })
    .run();
}

function seedProxmoxModule(
  db: DbClient,
  opts: { id: string; hostname: string; zone: string; targetIp: string; vmid: number },
): void {
  const serviceId = SERVICE_ID;
  ensureProxmoxService(db);
  db.insert(modules)
    .values({
      id: opts.id,
      name: opts.id,
      version: '1.0.0',
      manifestData: { requires: { machine: { zone: opts.zone } } },
      sourcePath: `/tmp/${opts.id}`,
      state: 'VERIFIED',
    })
    .run();
  db.insert(moduleInfrastructure)
    .values({
      id: `infra-${opts.id}`,
      moduleId: opts.id,
      infrastructureType: 'container_service',
      serviceId,
    })
    .run();
  for (const [key, value] of [
    ['hostname', opts.hostname],
    ['zone', opts.zone],
    ['target_ip', opts.targetIp],
    ['vmid', String(opts.vmid)],
  ]) {
    db.insert(moduleConfigs)
      .values({ moduleId: opts.id, key, value, valueJson: JSON.stringify(value) })
      .run();
  }
}

describe('backfillModuleSystems', () => {
  let db: DbClient;

  beforeEach(() => {
    db = createDbClient({ path: TEST_DB_PATH });
  });

  afterEach(async () => {
    db.$client.close();
    for (const suffix of ['', '-shm', '-wal']) {
      const p = `${TEST_DB_PATH}${suffix}`;
      if (existsSync(p)) await rm(p);
    }
  });

  test('reconstructs a pre-0007 proxmox deployment into module_systems', () => {
    seedProxmoxModule(db, {
      id: 'caddy',
      hostname: 'www',
      zone: 'dmz',
      targetIp: '10.0.10.10/24',
      vmid: 200,
    });
    expect(getModuleSystems('caddy', db)).toHaveLength(0);

    const filled = backfillModuleSystems(db);
    expect(filled).toEqual(['caddy']);

    const systems = getModuleSystems('caddy', db);
    expect(systems).toHaveLength(1);
    expect(systems[0]).toMatchObject({
      name: 'main',
      hostname: 'www',
      ipv4_address: '10.0.10.10', // CIDR stripped
      zone: 'dmz',
      infrastructure: { type: 'container_service', serviceId: 'svc-proxmox', vmid: 200 },
    });
  });

  test('is idempotent — a second run backfills nothing', () => {
    seedProxmoxModule(db, {
      id: 'authentik',
      hostname: 'authentik',
      zone: 'app',
      targetIp: '10.0.20.10/24',
      vmid: 201,
    });
    expect(backfillModuleSystems(db)).toEqual(['authentik']);
    expect(backfillModuleSystems(db)).toEqual([]);
    expect(getModuleSystems('authentik', db)).toHaveLength(1);
  });

  test('does not overwrite a system already recorded post-refactor', () => {
    seedProxmoxModule(db, {
      id: 'lunacycle',
      hostname: 'lunacycle',
      zone: 'app',
      targetIp: '10.0.20.11/24',
      vmid: 202,
    });
    // Simulate a deploy-time recording already present with a different IP.
    db.insert(moduleSystems)
      .values({
        moduleId: 'lunacycle',
        name: 'main',
        hostname: 'lunacycle',
        ipv4Address: '10.0.20.99',
        zone: 'app',
        infraType: 'container_service',
        serviceId: 'svc-proxmox',
        vmid: 202,
      })
      .run();

    expect(backfillModuleSystems(db)).toEqual([]);
    expect(getModuleSystems('lunacycle', db)[0].ipv4_address).toBe('10.0.20.99');
  });

  test('backfills a machine-pool deployment from the machine IP', () => {
    db.insert(machines)
      .values({
        id: 'm-1',
        hostname: 'pi-dns',
        ipAddress: '192.168.0.151',
        sshUser: 'peba',
        sshKeyEncrypted: JSON.stringify({ encryptedValue: '', iv: '', authTag: '' }),
        hardware: { cpu_cores: 4, memory_mb: 8192, disk_gb: 64 },
        zone: 'internal',
      })
      .run();
    db.insert(modules)
      .values({
        id: 'technitium',
        name: 'technitium',
        version: '1.0.0',
        manifestData: { requires: { machine: { zone: 'internal' } } },
        sourcePath: '/tmp/technitium',
        state: 'VERIFIED',
      })
      .run();
    db.insert(moduleInfrastructure)
      .values({
        id: 'infra-technitium',
        moduleId: 'technitium',
        infrastructureType: 'machine',
        machineId: 'm-1',
      })
      .run();
    db.insert(moduleConfigs)
      .values({ moduleId: 'technitium', key: 'hostname', value: 'dns-int', valueJson: '"dns-int"' })
      .run();

    expect(backfillModuleSystems(db)).toEqual(['technitium']);
    const systems = getModuleSystems('technitium', db);
    expect(systems[0]).toMatchObject({
      hostname: 'dns-int',
      ipv4_address: '192.168.0.151',
      zone: 'internal',
      infrastructure: { type: 'machine', machineId: 'm-1' },
    });
    expect(systems[0].infrastructure.vmid).toBeUndefined();
  });

  test('skips an API-only module (no declared systems)', () => {
    ensureProxmoxService(db);
    db.insert(modules)
      .values({
        id: 'namecheap',
        name: 'namecheap',
        version: '1.0.0',
        manifestData: { requires: {} },
        sourcePath: '/tmp/namecheap',
        state: 'INSTALLED',
      })
      .run();
    db.insert(moduleInfrastructure)
      .values({
        id: 'infra-namecheap',
        moduleId: 'namecheap',
        infrastructureType: 'container_service',
        serviceId: 'svc-proxmox',
      })
      .run();

    expect(backfillModuleSystems(db)).toEqual([]);
    expect(getModuleSystems('namecheap', db)).toHaveLength(0);
  });
});
