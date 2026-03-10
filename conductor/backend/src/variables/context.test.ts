import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDbClient } from '../db/client';
import { capabilities, ipAllocations, pluginConfigs, plugins, secrets, systemConfig } from '../db/schema';
import { buildContextFromData, buildResolutionContext } from './context';

const TEST_DB_PATH = './test-context.db';

describe('Variable Context', () => {
  let db: ReturnType<typeof createDbClient>;

  beforeEach(() => {
    db = createDbClient({ path: TEST_DB_PATH });

    // Create tables
    db.$client.run(`
      CREATE TABLE IF NOT EXISTS plugins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        version TEXT NOT NULL,
        description TEXT,
        state TEXT NOT NULL DEFAULT 'IMPORTED',
        manifest_data TEXT NOT NULL,
        source_path TEXT NOT NULL,
        imported_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        error_message TEXT
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS plugin_configs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        value_json TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        UNIQUE(plugin_id, key),
        FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS capabilities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL,
        capability_name TEXT NOT NULL,
        version TEXT NOT NULL,
        data TEXT NOT NULL,
        registered_at INTEGER NOT NULL DEFAULT (unixepoch()),
        FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS secrets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL,
        name TEXT NOT NULL,
        encrypted_value TEXT NOT NULL,
        iv TEXT NOT NULL,
        auth_tag TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS system_config (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        value TEXT NOT NULL,
        description TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS ip_allocations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL,
        vmid INTEGER NOT NULL UNIQUE,
        container_ip TEXT NOT NULL UNIQUE,
        zone TEXT NOT NULL,
        allocated_at INTEGER NOT NULL DEFAULT (unixepoch()),
        FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS vmid_reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vmid INTEGER NOT NULL UNIQUE,
        reason TEXT NOT NULL,
        reserved_at INTEGER NOT NULL DEFAULT (unixepoch())
      )
    `);

    db.$client.run(`
      CREATE TABLE IF NOT EXISTS ip_reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ip_start TEXT NOT NULL,
        ip_end TEXT,
        zone TEXT NOT NULL,
        reason TEXT NOT NULL,
        reserved_at INTEGER NOT NULL DEFAULT (unixepoch())
      )
    `);

    // Insert network config for DMZ zone (required for IPAM allocation)
    db.insert(systemConfig)
      .values([
        { key: 'network.dmz.subnet', value: '10.0.10.0/24' },
        { key: 'network.dmz.gateway', value: '10.0.10.1' },
        { key: 'network.dmz.vlan', value: '10' },
        { key: 'network.dmz.bridge', value: 'vmbr0' },
        // App zone config
        { key: 'network.app.subnet', value: '10.0.20.0/24' },
        { key: 'network.app.gateway', value: '10.0.20.1' },
        { key: 'network.app.vlan', value: '20' },
        { key: 'network.app.bridge', value: 'vmbr0' },
        // Secure zone config
        { key: 'network.secure.subnet', value: '10.0.30.0/24' },
        { key: 'network.secure.gateway', value: '10.0.30.1' },
        { key: 'network.secure.vlan', value: '30' },
        { key: 'network.secure.bridge', value: 'vmbr0' },
      ])
      .run();
  });

  afterEach(async () => {
    db.$client.close();

    if (existsSync(TEST_DB_PATH)) {
      await rm(TEST_DB_PATH);
    }
    const walPath = `${TEST_DB_PATH}-wal`;
    const shmPath = `${TEST_DB_PATH}-shm`;
    if (existsSync(walPath)) {
      await rm(walPath);
    }
    if (existsSync(shmPath)) {
      await rm(shmPath);
    }
  });

  describe('buildResolutionContext', () => {
    test('should build context with plugin configs', async () => {
      // Insert plugin first (for foreign key)
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('homebridge', 'Homebridge', '1.0.0', '/path', '{}')`,
      );

      db.insert(pluginConfigs)
        .values([
          { pluginId: 'homebridge', key: 'container_ip', value: '192.168.0.50' },
          { pluginId: 'homebridge', key: 'hostname', value: 'homebridge' },
        ])
        .run();

      const context = await buildResolutionContext('homebridge', db);

      expect(context.pluginId).toBe('homebridge');
      expect(context.selfConfig.container_ip).toBe('192.168.0.50');
      expect(context.selfConfig.hostname).toBe('homebridge');
      // Auto-derived variables
      expect(context.selfConfig['inventory.ansible_host']).toBe('192.168.0.50');
      expect(context.selfConfig['inventory.ansible_user']).toBe('root');
      expect(context.selfConfig['inventory.groups']).toBe('homebridge');
    });

    test('should build context with secrets', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('homebridge', 'Homebridge', '1.0.0', '/path', '{}')`,
      );

      db.insert(secrets)
        .values([
          {
            pluginId: 'homebridge',
            name: 'api_key',
            encryptedValue: 'secret123',
            iv: 'iv',
            authTag: 'tag',
          },
        ])
        .run();

      const context = await buildResolutionContext('homebridge', db);

      expect(context.secrets).toEqual({
        api_key: 'secret123',
      });
    });

    test('should build context with capabilities', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('dns-external', 'DNS', '1.0.0', '/path', '{}')`,
      );

      db.insert(capabilities)
        .values([
          {
            pluginId: 'dns-external',
            capabilityName: 'dns_external',
            version: '1.0.0',
            data: JSON.stringify({
              nameserver: 'ns1.example.com',
              zone: 'example.com',
            }),
          },
        ])
        .run();

      const context = await buildResolutionContext('homebridge', db);

      expect(context.capabilities).toEqual({
        dns_external: {
          nameserver: 'ns1.example.com',
          zone: 'example.com',
        },
      });
    });

    test('should load system config from database', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('homebridge', 'Homebridge', '1.0.0', '/path', '{}')`,
      );

      db.$client.run(`INSERT INTO system_config (key, value) VALUES ('dns.primary', '192.168.0.1')`);
      db.$client.run(`INSERT INTO system_config (key, value) VALUES ('network.domain', 'homelab.local')`);

      const context = await buildResolutionContext('homebridge', db);

      expect(context.systemConfig['dns.primary']).toBe('192.168.0.1');
      expect(context.systemConfig['network.domain']).toBe('homelab.local');
    });

    test('should build context with all data sources', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('caddy', 'Caddy', '1.0.0', '/path', '{}')`,
      );
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('dns-external', 'DNS', '1.0.0', '/path', '{}')`,
      );

      db.insert(pluginConfigs)
        .values({ pluginId: 'caddy', key: 'container_ip', value: '10.0.20.10' })
        .run();

      db.insert(secrets)
        .values({
          pluginId: 'caddy',
          name: 'ssl_cert',
          encryptedValue: 'cert_data',
          iv: 'iv',
          authTag: 'tag',
        })
        .run();

      db.insert(capabilities)
        .values({
          pluginId: 'dns-external',
          capabilityName: 'dns_external',
          version: '1.0.0',
          data: JSON.stringify({ nameserver: 'ns1.example.com' }),
        })
        .run();

      db.$client.run(`INSERT INTO system_config (key, value) VALUES ('dns.primary', '192.168.0.1')`);

      const context = await buildResolutionContext('caddy', db);

      expect(context.selfConfig.container_ip).toBe('10.0.20.10');
      expect(context.secrets.ssl_cert).toBe('cert_data');
      expect(context.capabilities.dns_external).toBeDefined();
      expect(context.systemConfig['dns.primary']).toBe('192.168.0.1');
    });

    test('should return empty maps for plugin with no data', async () => {
      const context = await buildResolutionContext('empty-plugin', db);

      expect(context.pluginId).toBe('empty-plugin');
      // Should have auto-derived inventory variables
      expect(context.selfConfig['inventory.ansible_user']).toBe('root');
      expect(context.selfConfig['inventory.groups']).toBe('empty-plugin');
      // Should not have ansible_host (no container_ip)
      expect(context.selfConfig['inventory.ansible_host']).toBeUndefined();
      expect(context.secrets).toEqual({});
      expect(context.capabilities).toEqual({});
      expect(context.systemConfig).toBeDefined();
    });

    test('should include VM resources from manifest', async () => {
      // Create plugin with VM resources
      db.insert(plugins)
        .values({
          id: 'grafana',
          name: 'Grafana',
          version: '1.0.0',
          sourcePath: '/test/grafana',
          manifestData: {
            id: 'grafana',
            name: 'Grafana',
            version: '1.0.0',
            resources: {
              vm: {
                cpu: 2,
                memory: 2048,
                disk: 20,
                storage: 'local-lvm',
                zone: 'app',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('grafana', db);

      expect(context.selfConfig['resources.vm.cpu']).toBe('2');
      expect(context.selfConfig['resources.vm.memory']).toBe('2048');
      expect(context.selfConfig['resources.vm.disk']).toBe('20');
      expect(context.selfConfig['resources.vm.storage']).toBe('local-lvm');
      expect(context.selfConfig['resources.vm.zone']).toBe('app');
    });

    test('should handle plugin without VM resources', async () => {
      // Create plugin without VM resources
      db.insert(plugins)
        .values({
          id: 'simple',
          name: 'Simple Plugin',
          version: '1.0.0',
          sourcePath: '/test/simple',
          manifestData: {
            id: 'simple',
            name: 'Simple Plugin',
            version: '1.0.0',
          },
        })
        .run();

      const context = await buildResolutionContext('simple', db);

      // Should not have resources.vm keys
      expect(context.selfConfig['resources.vm.cpu']).toBeUndefined();
      expect(context.selfConfig['resources.vm.memory']).toBeUndefined();
    });

    test('should auto-derive inventory variables from container_ip', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('test-plugin', 'Test', '1.0.0', '/path', '{}')`,
      );

      db.insert(pluginConfigs)
        .values({ pluginId: 'test-plugin', key: 'container_ip', value: '10.0.10.10/24' })
        .run();

      const context = await buildResolutionContext('test-plugin', db);

      // Should strip CIDR from container_ip
      expect(context.selfConfig['inventory.ansible_host']).toBe('10.0.10.10');
      expect(context.selfConfig['inventory.ansible_user']).toBe('root');
      expect(context.selfConfig['inventory.groups']).toBe('test-plugin');
    });

    test('should allow overriding ansible_user', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('custom', 'Custom', '1.0.0', '/path', '{}')`,
      );

      db.insert(pluginConfigs)
        .values([
          { pluginId: 'custom', key: 'container_ip', value: '10.0.20.10' },
          { pluginId: 'custom', key: 'inventory.ansible_user', value: 'admin' },
        ])
        .run();

      const context = await buildResolutionContext('custom', db);

      // Explicit config should override default
      expect(context.selfConfig['inventory.ansible_user']).toBe('admin');
      expect(context.selfConfig['inventory.ansible_host']).toBe('10.0.20.10');
    });

    test('should handle container_ip without CIDR', async () => {
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('no-cidr', 'No CIDR', '1.0.0', '/path', '{}')`,
      );

      db.insert(pluginConfigs)
        .values({ pluginId: 'no-cidr', key: 'container_ip', value: '192.168.1.100' })
        .run();

      const context = await buildResolutionContext('no-cidr', db);

      // Should work without CIDR notation
      expect(context.selfConfig['inventory.ansible_host']).toBe('192.168.1.100');
    });

    test('should auto-allocate IPAM resources when plugin declares vmid and container_ip', async () => {
      // Create plugin with manifest that declares vmid and container_ip
      db.insert(plugins)
        .values({
          id: 'auto-plugin',
          name: 'Auto Plugin',
          version: '1.0.0',
          sourcePath: '/test/auto',
          manifestData: {
            id: 'auto-plugin',
            name: 'Auto Plugin',
            version: '1.0.0',
            variables: {
              declares: [
                { name: 'vmid', type: 'integer', required: true, source: 'user' },
                { name: 'container_ip', type: 'string', required: true, source: 'user' },
              ],
            },
            resources: {
              vm: {
                zone: 'dmz',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('auto-plugin', db);

      // Should have auto-allocated vmid and container_ip
      expect(context.selfConfig.vmid).toBe('2100');
      expect(context.selfConfig.container_ip).toBe('10.0.10.10/24');

      // Verify allocation persisted to database
      const allocations = await db.select().from(ipAllocations).all();
      expect(allocations).toHaveLength(1);
      expect(allocations[0].pluginId).toBe('auto-plugin');
      expect(allocations[0].vmid).toBe(2100);
      expect(allocations[0].containerIp).toBe('10.0.10.10/24');

      // Verify config persisted to database
      const configs = await db
        .select()
        .from(pluginConfigs)
        .where(eq(pluginConfigs.pluginId, 'auto-plugin'))
        .all();
      const vmidConfig = configs.find((c) => c.key === 'vmid');
      const ipConfig = configs.find((c) => c.key === 'container_ip');
      expect(vmidConfig?.value).toBe('2100');
      expect(ipConfig?.value).toBe('10.0.10.10/24');
    });

    test('should reuse existing allocation if already allocated', async () => {
      // Create plugin
      db.insert(plugins)
        .values({
          id: 'existing-alloc',
          name: 'Existing Allocation',
          version: '1.0.0',
          sourcePath: '/test/existing',
          manifestData: {
            id: 'existing-alloc',
            name: 'Existing Allocation',
            version: '1.0.0',
            variables: {
              declares: [
                { name: 'vmid', type: 'integer', required: true, source: 'user' },
                { name: 'container_ip', type: 'string', required: true, source: 'user' },
              ],
            },
          },
        })
        .run();

      // Pre-create allocation
      db.insert(ipAllocations)
        .values({
          pluginId: 'existing-alloc',
          vmid: 2150,
          containerIp: '10.0.10.50/24',
          zone: 'dmz',
        })
        .run();

      const context = await buildResolutionContext('existing-alloc', db);

      // Should reuse existing allocation
      expect(context.selfConfig.vmid).toBe('2150');
      expect(context.selfConfig.container_ip).toBe('10.0.10.50/24');

      // Should not create duplicate allocation
      const allocations = await db.select().from(ipAllocations).all();
      expect(allocations).toHaveLength(1);
    });

    test('should skip IPAM allocation if vmid and container_ip already configured', async () => {
      // Create plugin with existing config
      db.insert(plugins)
        .values({
          id: 'manual-config',
          name: 'Manual Config',
          version: '1.0.0',
          sourcePath: '/test/manual',
          manifestData: {
            id: 'manual-config',
            name: 'Manual Config',
            version: '1.0.0',
            variables: {
              declares: [
                { name: 'vmid', type: 'integer', required: true, source: 'user' },
                { name: 'container_ip', type: 'string', required: true, source: 'user' },
              ],
            },
          },
        })
        .run();

      db.insert(pluginConfigs)
        .values([
          { pluginId: 'manual-config', key: 'vmid', value: '9999' },
          { pluginId: 'manual-config', key: 'container_ip', value: '192.168.99.99/24' },
        ])
        .run();

      const context = await buildResolutionContext('manual-config', db);

      // Should use existing config
      expect(context.selfConfig.vmid).toBe('9999');
      expect(context.selfConfig.container_ip).toBe('192.168.99.99/24');

      // Should not create allocation
      const allocations = await db.select().from(ipAllocations).all();
      expect(allocations).toHaveLength(0);
    });

    test('should skip IPAM allocation for VPS plugins without container_ip', async () => {
      // Create VPS plugin (no container_ip variable)
      db.insert(plugins)
        .values({
          id: 'vps-plugin',
          name: 'VPS Plugin',
          version: '1.0.0',
          sourcePath: '/test/vps',
          manifestData: {
            id: 'vps-plugin',
            name: 'VPS Plugin',
            version: '1.0.0',
            variables: {
              declares: [{ name: 'vps_ip', type: 'string', required: true, source: 'user' }],
            },
          },
        })
        .run();

      const context = await buildResolutionContext('vps-plugin', db);

      // Should not allocate IPAM resources
      expect(context.selfConfig.vmid).toBeUndefined();
      expect(context.selfConfig.container_ip).toBeUndefined();

      const allocations = await db.select().from(ipAllocations).all();
      expect(allocations).toHaveLength(0);
    });

    test('should allocate sequential VMIDs for multiple plugins', async () => {
      // Create first plugin
      db.insert(plugins)
        .values({
          id: 'plugin1',
          name: 'Plugin 1',
          version: '1.0.0',
          sourcePath: '/test/p1',
          manifestData: {
            id: 'plugin1',
            name: 'Plugin 1',
            version: '1.0.0',
            variables: {
              declares: [
                { name: 'vmid', type: 'integer', required: true, source: 'user' },
                { name: 'container_ip', type: 'string', required: true, source: 'user' },
              ],
            },
          },
        })
        .run();

      // Create second plugin
      db.insert(plugins)
        .values({
          id: 'plugin2',
          name: 'Plugin 2',
          version: '1.0.0',
          sourcePath: '/test/p2',
          manifestData: {
            id: 'plugin2',
            name: 'Plugin 2',
            version: '1.0.0',
            variables: {
              declares: [
                { name: 'vmid', type: 'integer', required: true, source: 'user' },
                { name: 'container_ip', type: 'string', required: true, source: 'user' },
              ],
            },
          },
        })
        .run();

      // Allocate for both
      const context1 = await buildResolutionContext('plugin1', db);
      const context2 = await buildResolutionContext('plugin2', db);

      // Should have sequential VMIDs
      expect(context1.selfConfig.vmid).toBe('2100');
      expect(context2.selfConfig.vmid).toBe('2101');

      // Should have sequential IPs
      expect(context1.selfConfig.container_ip).toBe('10.0.10.10/24');
      expect(context2.selfConfig.container_ip).toBe('10.0.10.11/24');

      const allocations = await db.select().from(ipAllocations).all();
      expect(allocations).toHaveLength(2);
    });

    test('should auto-assign hostname from well-known capability', async () => {
      // Create plugin providing public_web capability
      db.insert(plugins)
        .values({
          id: 'caddy',
          name: 'Caddy',
          version: '1.0.0',
          sourcePath: '/test/caddy',
          manifestData: {
            id: 'caddy',
            name: 'Caddy',
            version: '1.0.0',
            provides: {
              capabilities: [
                {
                  name: 'public_web',
                  version: '1.0.0',
                  data: {},
                },
              ],
            },
          },
        })
        .run();

      const context = await buildResolutionContext('caddy', db);

      // Should auto-assign canonical hostname
      expect(context.selfConfig.hostname).toBe('www');

      // Verify persisted to database
      const configs = await db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, 'caddy')).all();
      const hostnameConfig = configs.find((c) => c.key === 'hostname');
      expect(hostnameConfig?.value).toBe('www');
    });

    test('should auto-assign zone from well-known capability', async () => {
      // Create plugin providing auth capability (requires secure zone)
      db.insert(plugins)
        .values({
          id: 'authentik',
          name: 'Authentik',
          version: '1.0.0',
          sourcePath: '/test/authentik',
          manifestData: {
            id: 'authentik',
            name: 'Authentik',
            version: '1.0.0',
            provides: {
              capabilities: [
                {
                  name: 'auth',
                  version: '1.0.0',
                  data: {},
                },
              ],
            },
          },
        })
        .run();

      const context = await buildResolutionContext('authentik', db);

      // Should auto-assign required zone
      expect(context.selfConfig.zone).toBe('secure');
      expect(context.selfConfig.hostname).toBe('auth');

      // Verify persisted to database
      const configs = await db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, 'authentik')).all();
      const zoneConfig = configs.find((c) => c.key === 'zone');
      expect(zoneConfig?.value).toBe('secure');
    });

    test('should respect explicit hostname override', async () => {
      // Create plugin with manual hostname config
      db.insert(plugins)
        .values({
          id: 'custom-web',
          name: 'Custom Web',
          version: '1.0.0',
          sourcePath: '/test/custom',
          manifestData: {
            id: 'custom-web',
            name: 'Custom Web',
            version: '1.0.0',
            provides: {
              capabilities: [
                {
                  name: 'public_web',
                  version: '1.0.0',
                  data: {},
                },
              ],
            },
          },
        })
        .run();

      db.insert(pluginConfigs).values({ pluginId: 'custom-web', key: 'hostname', value: 'custom' }).run();

      const context = await buildResolutionContext('custom-web', db);

      // Should use explicit config
      expect(context.selfConfig.hostname).toBe('custom');
    });

    test('should fail when hostname conflicts with existing plugin', async () => {
      // Create first plugin with public_web
      db.insert(plugins)
        .values({
          id: 'caddy',
          name: 'Caddy',
          version: '1.0.0',
          sourcePath: '/test/caddy',
          manifestData: {
            id: 'caddy',
            name: 'Caddy',
            version: '1.0.0',
            provides: {
              capabilities: [{ name: 'public_web', version: '1.0.0', data: {} }],
            },
          },
        })
        .run();

      // Generate context (assigns hostname=www)
      await buildResolutionContext('caddy', db);

      // Create second plugin also providing public_web
      db.insert(plugins)
        .values({
          id: 'nginx',
          name: 'Nginx',
          version: '1.0.0',
          sourcePath: '/test/nginx',
          manifestData: {
            id: 'nginx',
            name: 'Nginx',
            version: '1.0.0',
            provides: {
              capabilities: [{ name: 'public_web', version: '1.0.0', data: {} }],
            },
          },
        })
        .run();

      // Should fail with hostname conflict
      await expect(buildResolutionContext('nginx', db)).rejects.toThrow(
        "Hostname 'www' (from capability 'public_web') is already used by plugin 'caddy'",
      );
    });

    test('should fail when plugin zone conflicts with capability requirement', async () => {
      // Create plugin with wrong zone for capability
      db.insert(plugins)
        .values({
          id: 'bad-auth',
          name: 'Bad Auth',
          version: '1.0.0',
          sourcePath: '/test/bad-auth',
          manifestData: {
            id: 'bad-auth',
            name: 'Bad Auth',
            version: '1.0.0',
            provides: {
              capabilities: [{ name: 'auth', version: '1.0.0', data: {} }],
            },
            resources: {
              vm: {
                zone: 'dmz', // Wrong zone for auth capability
              },
            },
          },
        })
        .run();

      // Should fail zone enforcement
      await expect(buildResolutionContext('bad-auth', db)).rejects.toThrow(
        "Capability 'auth' requires zone='secure' (security requirement). Plugin specifies zone='dmz'",
      );
    });

    test('should skip well-known assignment for non-well-known capabilities', async () => {
      // Create plugin with custom capability
      db.insert(plugins)
        .values({
          id: 'custom-plugin',
          name: 'Custom Plugin',
          version: '1.0.0',
          sourcePath: '/test/custom',
          manifestData: {
            id: 'custom-plugin',
            name: 'Custom Plugin',
            version: '1.0.0',
            provides: {
              capabilities: [{ name: 'custom_capability', version: '1.0.0', data: {} }],
            },
          },
        })
        .run();

      const context = await buildResolutionContext('custom-plugin', db);

      // Should not auto-assign anything
      expect(context.selfConfig.hostname).toBeUndefined();
      expect(context.selfConfig.zone).toBeUndefined();
    });

    test('should prioritize first well-known capability when multiple provided', async () => {
      // Create plugin providing multiple well-known capabilities
      db.insert(plugins)
        .values({
          id: 'multi-cap',
          name: 'Multi Cap',
          version: '1.0.0',
          sourcePath: '/test/multi',
          manifestData: {
            id: 'multi-cap',
            name: 'Multi Cap',
            version: '1.0.0',
            provides: {
              capabilities: [
                { name: 'public_web', version: '1.0.0', data: {} }, // First
                { name: 'auth', version: '1.0.0', data: {} }, // Second
              ],
            },
          },
        })
        .run();

      const context = await buildResolutionContext('multi-cap', db);

      // Should use first capability (public_web)
      expect(context.selfConfig.hostname).toBe('www');
      expect(context.selfConfig.zone).toBe('dmz');
    });

    test('should auto-apply VM resource defaults from manifest', async () => {
      // Create plugin with VM resource defaults
      db.insert(plugins)
        .values({
          id: 'app-with-resources',
          name: 'App With Resources',
          version: '1.0.0',
          sourcePath: '/test/app',
          manifestData: {
            id: 'app-with-resources',
            name: 'App With Resources',
            version: '1.0.0',
            resources: {
              vm: {
                cpu: 2,
                memory: 2048,
                disk: 20,
                storage: 'local-lvm',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('app-with-resources', db);

      // Should auto-apply all VM resource defaults
      expect(context.selfConfig.cores).toBe('2');
      expect(context.selfConfig.memory).toBe('2048');
      expect(context.selfConfig.disk).toBe('20');
      expect(context.selfConfig.storage).toBe('local-lvm');

      // Verify persisted to database
      const configs = await db
        .select()
        .from(pluginConfigs)
        .where(eq(pluginConfigs.pluginId, 'app-with-resources'))
        .all();

      expect(configs.find((c) => c.key === 'cores')?.value).toBe('2');
      expect(configs.find((c) => c.key === 'memory')?.value).toBe('2048');
      expect(configs.find((c) => c.key === 'disk')?.value).toBe('20');
      expect(configs.find((c) => c.key === 'storage')?.value).toBe('local-lvm');
    });

    test('should respect user overrides for VM resources', async () => {
      // Create plugin with VM resource defaults
      db.insert(plugins)
        .values({
          id: 'custom-resources',
          name: 'Custom Resources',
          version: '1.0.0',
          sourcePath: '/test/custom',
          manifestData: {
            id: 'custom-resources',
            name: 'Custom Resources',
            version: '1.0.0',
            resources: {
              vm: {
                cpu: 2,
                memory: 2048,
              },
            },
          },
        })
        .run();

      // User explicitly sets higher memory
      db.insert(pluginConfigs)
        .values([
          { pluginId: 'custom-resources', key: 'cores', value: '4' },
          { pluginId: 'custom-resources', key: 'memory', value: '4096' },
        ])
        .run();

      const context = await buildResolutionContext('custom-resources', db);

      // Should use user overrides, not manifest defaults
      expect(context.selfConfig.cores).toBe('4');
      expect(context.selfConfig.memory).toBe('4096');
    });

    test('should handle plugins without VM resources', async () => {
      // Create plugin with no VM resources section
      db.insert(plugins)
        .values({
          id: 'no-resources',
          name: 'No Resources',
          version: '1.0.0',
          sourcePath: '/test/no-res',
          manifestData: {
            id: 'no-resources',
            name: 'No Resources',
            version: '1.0.0',
          },
        })
        .run();

      const context = await buildResolutionContext('no-resources', db);

      // Should not have any VM resource values
      expect(context.selfConfig.cores).toBeUndefined();
      expect(context.selfConfig.memory).toBeUndefined();
      expect(context.selfConfig.disk).toBeUndefined();
      expect(context.selfConfig.storage).toBeUndefined();
    });

    test('should only apply defined VM resource fields', async () => {
      // Create plugin with partial VM resources
      db.insert(plugins)
        .values({
          id: 'partial-resources',
          name: 'Partial Resources',
          version: '1.0.0',
          sourcePath: '/test/partial',
          manifestData: {
            id: 'partial-resources',
            name: 'Partial Resources',
            version: '1.0.0',
            resources: {
              vm: {
                cpu: 1,
                memory: 512,
                // No disk or storage specified
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('partial-resources', db);

      // Should apply specified fields
      expect(context.selfConfig.cores).toBe('1');
      expect(context.selfConfig.memory).toBe('512');

      // Should not have unspecified fields
      expect(context.selfConfig.disk).toBeUndefined();
      expect(context.selfConfig.storage).toBeUndefined();
    });

    test('should auto-derive network config from dmz zone', async () => {
      // Create plugin in DMZ zone
      db.insert(plugins)
        .values({
          id: 'dmz-plugin',
          name: 'DMZ Plugin',
          version: '1.0.0',
          sourcePath: '/test/dmz',
          manifestData: {
            id: 'dmz-plugin',
            name: 'DMZ Plugin',
            version: '1.0.0',
            resources: {
              vm: {
                zone: 'dmz',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('dmz-plugin', db);

      // Should auto-derive all network config from DMZ zone
      expect(context.selfConfig.gateway).toBe('10.0.10.1');
      expect(context.selfConfig.vlan).toBe('10');
      expect(context.selfConfig.subnet).toBe('10.0.10.0/24');
      expect(context.selfConfig.bridge).toBe('vmbr0');

      // Verify persisted to database
      const configs = await db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, 'dmz-plugin')).all();

      expect(configs.find((c) => c.key === 'gateway')?.value).toBe('10.0.10.1');
      expect(configs.find((c) => c.key === 'vlan')?.value).toBe('10');
      expect(configs.find((c) => c.key === 'subnet')?.value).toBe('10.0.10.0/24');
      expect(configs.find((c) => c.key === 'bridge')?.value).toBe('vmbr0');
    });

    test('should auto-derive network config from app zone', async () => {
      // Create plugin in app zone
      db.insert(plugins)
        .values({
          id: 'app-plugin',
          name: 'App Plugin',
          version: '1.0.0',
          sourcePath: '/test/app',
          manifestData: {
            id: 'app-plugin',
            name: 'App Plugin',
            version: '1.0.0',
            resources: {
              vm: {
                zone: 'app',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('app-plugin', db);

      // Should auto-derive network config from app zone
      expect(context.selfConfig.gateway).toBe('10.0.20.1');
      expect(context.selfConfig.vlan).toBe('20');
      expect(context.selfConfig.subnet).toBe('10.0.20.0/24');
      expect(context.selfConfig.bridge).toBe('vmbr0');
    });

    test('should auto-derive network config from secure zone', async () => {
      // Create plugin in secure zone
      db.insert(plugins)
        .values({
          id: 'secure-plugin',
          name: 'Secure Plugin',
          version: '1.0.0',
          sourcePath: '/test/secure',
          manifestData: {
            id: 'secure-plugin',
            name: 'Secure Plugin',
            version: '1.0.0',
            resources: {
              vm: {
                zone: 'secure',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('secure-plugin', db);

      // Should auto-derive network config from secure zone
      expect(context.selfConfig.gateway).toBe('10.0.30.1');
      expect(context.selfConfig.vlan).toBe('30');
      expect(context.selfConfig.subnet).toBe('10.0.30.0/24');
      expect(context.selfConfig.bridge).toBe('vmbr0');
    });

    test('should use zone from config if specified', async () => {
      // Create plugin with zone in config (not manifest)
      db.insert(plugins)
        .values({
          id: 'config-zone',
          name: 'Config Zone',
          version: '1.0.0',
          sourcePath: '/test/config-zone',
          manifestData: {
            id: 'config-zone',
            name: 'Config Zone',
            version: '1.0.0',
          },
        })
        .run();

      db.insert(pluginConfigs).values({ pluginId: 'config-zone', key: 'zone', value: 'app' }).run();

      const context = await buildResolutionContext('config-zone', db);

      // Should use zone from config and derive network settings
      expect(context.selfConfig.gateway).toBe('10.0.20.1');
      expect(context.selfConfig.vlan).toBe('20');
    });

    test('should respect user overrides for network config', async () => {
      // Create plugin with zone
      db.insert(plugins)
        .values({
          id: 'custom-network',
          name: 'Custom Network',
          version: '1.0.0',
          sourcePath: '/test/custom-net',
          manifestData: {
            id: 'custom-network',
            name: 'Custom Network',
            version: '1.0.0',
            resources: {
              vm: {
                zone: 'dmz',
              },
            },
          },
        })
        .run();

      // User explicitly sets different gateway
      db.insert(pluginConfigs)
        .values([
          { pluginId: 'custom-network', key: 'gateway', value: '10.0.10.254' },
          { pluginId: 'custom-network', key: 'vlan', value: '100' },
        ])
        .run();

      const context = await buildResolutionContext('custom-network', db);

      // Should use user overrides, not zone defaults
      expect(context.selfConfig.gateway).toBe('10.0.10.254');
      expect(context.selfConfig.vlan).toBe('100');

      // Should still auto-derive unset fields
      expect(context.selfConfig.subnet).toBe('10.0.10.0/24');
      expect(context.selfConfig.bridge).toBe('vmbr0');
    });

    test('should skip zone-based networking for external zone', async () => {
      // Create VPS plugin (external zone)
      db.insert(plugins)
        .values({
          id: 'vps-external',
          name: 'VPS External',
          version: '1.0.0',
          sourcePath: '/test/vps',
          manifestData: {
            id: 'vps-external',
            name: 'VPS External',
            version: '1.0.0',
            resources: {
              vm: {
                zone: 'external',
              },
            },
          },
        })
        .run();

      const context = await buildResolutionContext('vps-external', db);

      // Should not auto-derive network config for external zone
      expect(context.selfConfig.gateway).toBeUndefined();
      expect(context.selfConfig.vlan).toBeUndefined();
      expect(context.selfConfig.subnet).toBeUndefined();
      expect(context.selfConfig.bridge).toBeUndefined();
    });

    test('should handle missing system network config gracefully', async () => {
      // Create plugin in zone without system config
      db.insert(plugins)
        .values({
          id: 'no-net-config',
          name: 'No Net Config',
          version: '1.0.0',
          sourcePath: '/test/no-net',
          manifestData: {
            id: 'no-net-config',
            name: 'No Net Config',
            version: '1.0.0',
            resources: {
              vm: {
                zone: 'dmz',
              },
            },
          },
        })
        .run();

      // Remove all network config from system
      await db.delete(systemConfig).run();

      const context = await buildResolutionContext('no-net-config', db);

      // Should not fail, just not have network config
      expect(context.selfConfig.gateway).toBeUndefined();
      expect(context.selfConfig.vlan).toBeUndefined();
    });

    test('should handle plugin without zone', async () => {
      // Create plugin without zone specified
      db.insert(plugins)
        .values({
          id: 'no-zone',
          name: 'No Zone',
          version: '1.0.0',
          sourcePath: '/test/no-zone',
          manifestData: {
            id: 'no-zone',
            name: 'No Zone',
            version: '1.0.0',
          },
        })
        .run();

      const context = await buildResolutionContext('no-zone', db);

      // Should not auto-derive network config (no zone)
      expect(context.selfConfig.gateway).toBeUndefined();
      expect(context.selfConfig.vlan).toBeUndefined();
      expect(context.selfConfig.subnet).toBeUndefined();
    });
  });

  describe('buildContextFromData', () => {
    test('should build context from explicit data', () => {
      const context = buildContextFromData('test-plugin', {
        selfConfig: { ip: '192.168.0.50' },
        secrets: { key: 'secret' },
        capabilities: { dns: { server: 'ns1' } },
      });

      expect(context.pluginId).toBe('test-plugin');
      expect(context.selfConfig.ip).toBe('192.168.0.50');
      // Auto-derived variables
      expect(context.selfConfig['inventory.ansible_user']).toBe('root');
      expect(context.selfConfig['inventory.groups']).toBe('test-plugin');
      expect(context.secrets).toEqual({ key: 'secret' });
      expect(context.capabilities).toEqual({ dns: { server: 'ns1' } });
    });

    test('should use provided system config', () => {
      const context = buildContextFromData('test-plugin', {
        systemConfig: { 'dns.primary': '192.168.0.1', 'network.domain': 'homelab.local' },
      });

      expect(context.systemConfig['dns.primary']).toBe('192.168.0.1');
      expect(context.systemConfig['network.domain']).toBe('homelab.local');
    });

    test('should have empty system config when none provided', () => {
      const context = buildContextFromData('test-plugin');

      expect(context.systemConfig).toEqual({});
    });

    test('should return empty maps when no data provided', () => {
      const context = buildContextFromData('test-plugin');

      // Should still have auto-derived inventory variables
      expect(context.selfConfig['inventory.ansible_user']).toBe('root');
      expect(context.selfConfig['inventory.groups']).toBe('test-plugin');
      expect(context.secrets).toEqual({});
      expect(context.capabilities).toEqual({});
    });

    test('should auto-derive inventory variables in buildContextFromData', () => {
      const context = buildContextFromData('my-plugin', {
        selfConfig: { container_ip: '10.0.30.15/24', hostname: 'my-host' },
      });

      expect(context.selfConfig['inventory.ansible_host']).toBe('10.0.30.15');
      expect(context.selfConfig['inventory.ansible_user']).toBe('root');
      expect(context.selfConfig['inventory.groups']).toBe('my-plugin');
    });
  });
});
