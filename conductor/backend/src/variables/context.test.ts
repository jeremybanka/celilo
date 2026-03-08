import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createDbClient } from '../db/client';
import { capabilities, pluginConfigs, plugins, secrets } from '../db/schema';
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
