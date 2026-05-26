/**
 * Unit tests for `loadHookConfigMap`.
 *
 * The helper centralises the "build the config map a hook script will
 * see" logic across `capability-loader`, `run-named-hook`, and
 * `health-runner`. The behaviour under test:
 *
 *   1. `module_configs` rows are loaded as-is, parsed via `valueJson`
 *      when present.
 *   2. If `target_ip` is already in the rows, the machine fallback is
 *      skipped entirely (deploy already wrote it).
 *   3. If `target_ip` isn't set AND the module has a `module_infrastructure`
 *      row pointing at a machine, fill BOTH `target_ip` and `ip.primary`
 *      from `machines.ipAddress`.
 *   4. If neither is true (no infra row, or infra has no machineId,
 *      or the machine record is gone), neither key gets filled.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { DbClient } from '../db/client';
import { machines, moduleInfrastructure, modules } from '../db/schema';
import { upsertModuleConfig } from '../services/module-config';
import { cleanupTestDatabase, setupTestDatabase } from '../test-utils/database';
import { loadHookConfigMap } from './load-hook-config';

describe('loadHookConfigMap', () => {
  let db: DbClient;

  beforeEach(async () => {
    db = await setupTestDatabase();
    db.insert(modules)
      .values({
        id: 'mod',
        name: 'test',
        version: '1.0.0',
        sourcePath: '/tmp/x',
        manifestData: {},
      })
      .run();
  });

  afterEach(async () => {
    await cleanupTestDatabase(db);
  });

  test('returns empty config map when no rows + no infrastructure', async () => {
    const result = await loadHookConfigMap('mod', db);
    expect(result).toEqual({});
  });

  test('returns scalar string config values from module_configs', async () => {
    upsertModuleConfig(db, 'mod', 'hostname', 'caddy');
    upsertModuleConfig(db, 'mod', 'acme_email', 'admin@example.com');

    const result = await loadHookConfigMap('mod', db);
    expect(result).toEqual({ hostname: 'caddy', acme_email: 'admin@example.com' });
  });

  test('parses valueJson for complex types (arrays, objects)', async () => {
    upsertModuleConfig(db, 'mod', 'hostnames', ['www.example.com', 'example.com']);
    upsertModuleConfig(db, 'mod', 'plain', 'string-val');

    const result = await loadHookConfigMap('mod', db);
    expect(result.hostnames).toEqual(['www.example.com', 'example.com']);
    expect(result.plain).toBe('string-val');
  });

  test('preserves primitive types (numbers, booleans) — Defect 1 round-trip', async () => {
    // The headline defect that motivated Commit C: primitives used to
    // stringify on write and come back as strings (e.g. ssh_external_port:
    // 2222 → stored "2222" → read "2222" → silently broke
    // firewall.exposeService that expected a number). With upsertModuleConfig
    // routing through JSON, types round-trip cleanly.
    upsertModuleConfig(db, 'mod', 'port', 2222);
    upsertModuleConfig(db, 'mod', 'enabled', true);
    upsertModuleConfig(db, 'mod', 'disabled', false);

    const result = await loadHookConfigMap('mod', db);
    expect(result.port).toBe(2222);
    expect(typeof result.port).toBe('number');
    expect(result.enabled).toBe(true);
    expect(typeof result.enabled).toBe('boolean');
    expect(result.disabled).toBe(false);
  });

  test('preserves an explicit target_ip in module_configs (skips machine fallback)', async () => {
    upsertModuleConfig(db, 'mod', 'target_ip', '10.0.10.10');
    // A machine record exists but should NOT override the explicit value.
    db.insert(machines)
      .values({
        id: 'machine-1',
        hostname: 'm1',
        zone: 'dmz',
        ipAddress: '192.168.0.99',
        sshUser: 'root',
        sshKeyEncrypted: 'x',
        hardware: { cpu_cores: 1, memory_mb: 512, disk_gb: 10 },
      })
      .run();
    db.insert(moduleInfrastructure)
      .values({
        id: `infra-${Math.random().toString(36).slice(2)}`,
        moduleId: 'mod',
        infrastructureType: 'machine',
        machineId: 'machine-1',
      })
      .run();

    const result = await loadHookConfigMap('mod', db);
    expect(result.target_ip).toBe('10.0.10.10');
    // ip.primary is only filled by the fallback path; explicit
    // target_ip means the helper short-circuits and never looks at the
    // machine.
    expect(result['ip.primary']).toBeUndefined();
  });

  test('fills BOTH target_ip and ip.primary from machine.ipAddress when target_ip is unset', async () => {
    db.insert(machines)
      .values({
        id: 'machine-1',
        hostname: 'caddy-host',
        zone: 'dmz',
        ipAddress: '10.0.10.10',
        sshUser: 'root',
        sshKeyEncrypted: 'x',
        hardware: { cpu_cores: 1, memory_mb: 512, disk_gb: 10 },
      })
      .run();
    db.insert(moduleInfrastructure)
      .values({
        id: `infra-${Math.random().toString(36).slice(2)}`,
        moduleId: 'mod',
        infrastructureType: 'machine',
        machineId: 'machine-1',
      })
      .run();

    const result = await loadHookConfigMap('mod', db);
    expect(result.target_ip).toBe('10.0.10.10');
    expect(result['ip.primary']).toBe('10.0.10.10');
  });

  test('leaves target_ip unset when there is no infrastructure record', async () => {
    upsertModuleConfig(db, 'mod', 'hostname', 'caddy');
    // no moduleInfrastructure row inserted

    const result = await loadHookConfigMap('mod', db);
    expect(result.hostname).toBe('caddy');
    expect(result.target_ip).toBeUndefined();
    expect(result['ip.primary']).toBeUndefined();
  });

  test('leaves target_ip unset when infrastructure row has no machineId', async () => {
    db.insert(moduleInfrastructure)
      .values({
        id: `infra-${Math.random().toString(36).slice(2)}`,
        moduleId: 'mod',
        infrastructureType: 'container_service',
        machineId: null,
      })
      .run();

    const result = await loadHookConfigMap('mod', db);
    expect(result.target_ip).toBeUndefined();
    expect(result['ip.primary']).toBeUndefined();
  });
});
