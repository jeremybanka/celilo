import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createDbClient } from '../db/client';
import { capabilities, pluginConfigs, plugins, secrets, systemConfig } from '../db/schema';
import type { NewPlugin } from '../db/schema';
import { CrossPluginDataManager } from './cross-plugin-data-manager';

describe('CrossPluginDataManager', () => {
  let db: ReturnType<typeof createDbClient>;
  let manager: CrossPluginDataManager;
  let testDbPath: string;

  beforeEach(async () => {
    testDbPath = `./test-cross-plugin-${Date.now()}-${Math.random()}.db`;
    db = createDbClient({ path: testDbPath });

    // Create tables
    db.$client.run(`
      CREATE TABLE plugins (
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
      CREATE TABLE plugin_configs (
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
      CREATE TABLE secrets (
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
      CREATE TABLE capabilities (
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
      CREATE TABLE system_config (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        key TEXT NOT NULL UNIQUE,
        value TEXT NOT NULL,
        description TEXT,
        created_at INTEGER NOT NULL DEFAULT (unixepoch()),
        updated_at INTEGER NOT NULL DEFAULT (unixepoch())
      )
    `);

    // Insert test plugin
    const testPlugin: NewPlugin = {
      id: 'test-plugin',
      name: 'Test Plugin',
      version: '1.0.0',
      sourcePath: '/test',
      manifestData: {},
    };
    db.insert(plugins).values(testPlugin).run();

    // Insert system config
    db.insert(systemConfig)
      .values({
        key: 'dns.primary',
        value: '1.1.1.1',
      })
      .run();

    // Create and initialize manager
    manager = new CrossPluginDataManager(db);
    await manager.initialize();
  });

  afterEach(async () => {
    db.$client.close();
    if (existsSync(testDbPath)) {
      await unlink(testDbPath);
    }
    const walPath = `${testDbPath}-wal`;
    const shmPath = `${testDbPath}-shm`;
    if (existsSync(walPath)) {
      await unlink(walPath);
    }
    if (existsSync(shmPath)) {
      await unlink(shmPath);
    }
  });

  describe('Configuration Storage', () => {
    test('should store and retrieve string config', async () => {
      await manager.storeConfigData('test-plugin', 'hostname', 'example.com', false);

      const value = manager.getConfigData('test-plugin', 'hostname');
      expect(value).toBe('example.com');
    });

    test('should store and retrieve number config', async () => {
      await manager.storeConfigData('test-plugin', 'port', 8080, false);

      const value = manager.getConfigData('test-plugin', 'port');
      expect(value).toBe(8080);
    });

    test('should store and retrieve boolean config', async () => {
      await manager.storeConfigData('test-plugin', 'enabled', true, false);

      const value = manager.getConfigData('test-plugin', 'enabled');
      expect(value).toBe(true);
    });

    test('should store and retrieve array config', async () => {
      const arrayValue = ['item1', 'item2', 'item3'];
      await manager.storeConfigData('test-plugin', 'items', arrayValue, false);

      const value = manager.getConfigData('test-plugin', 'items');
      expect(value).toEqual(arrayValue);
    });

    test('should store and retrieve object config', async () => {
      const objectValue = { host: 'localhost', port: 5432, database: 'test' };
      await manager.storeConfigData('test-plugin', 'db_config', objectValue, false);

      const value = manager.getConfigData('test-plugin', 'db_config');
      expect(value).toEqual(objectValue);
    });

    test('should update existing config', async () => {
      await manager.storeConfigData('test-plugin', 'hostname', 'old.example.com', false);
      await manager.storeConfigData('test-plugin', 'hostname', 'new.example.com', false);

      const value = manager.getConfigData('test-plugin', 'hostname');
      expect(value).toBe('new.example.com');

      // Should only have one record
      const allConfigs = db.select().from(pluginConfigs).all();
      expect(allConfigs).toHaveLength(1);
    });

    test('should return null for non-existent config', () => {
      const value = manager.getConfigData('test-plugin', 'nonexistent');
      expect(value).toBeNull();
    });
  });

  describe('Secret Storage', () => {
    test('should store and retrieve secret', async () => {
      const secretValue = 'super-secret-password';
      await manager.storeSecret('test-plugin', 'db_password', secretValue);

      const retrieved = manager.getSecret('test-plugin', 'db_password');
      expect(retrieved).toBe(secretValue);
    });

    test('should encrypt secrets in database', async () => {
      const secretValue = 'my-secret';
      await manager.storeSecret('test-plugin', 'api_key', secretValue);

      // Read directly from database
      const secret = db.select().from(secrets).get();
      expect(secret).toBeDefined();

      // Encrypted value should not equal plaintext
      expect(secret?.encryptedValue).not.toBe(secretValue);

      // Should have IV and auth tag
      expect(secret?.iv).toBeDefined();
      expect(secret?.authTag).toBeDefined();
    });

    test('should update existing secret', async () => {
      await manager.storeSecret('test-plugin', 'password', 'old-password');
      await manager.storeSecret('test-plugin', 'password', 'new-password');

      const retrieved = manager.getSecret('test-plugin', 'password');
      expect(retrieved).toBe('new-password');

      // Should only have one record
      const allSecrets = db.select().from(secrets).all();
      expect(allSecrets).toHaveLength(1);
    });

    test('should return null for non-existent secret', () => {
      const value = manager.getSecret('test-plugin', 'nonexistent');
      expect(value).toBeNull();
    });

    test('should get all secrets for a plugin', async () => {
      await manager.storeSecret('test-plugin', 'password', 'pass123');
      await manager.storeSecret('test-plugin', 'api_key', 'key456');
      await manager.storeSecret('test-plugin', 'token', 'token789');

      const allSecrets = manager.getAllSecrets('test-plugin');

      expect(allSecrets).toEqual({
        password: 'pass123',
        api_key: 'key456',
        token: 'token789',
      });
    });

    test('should store secret via storeConfigData with isSecret=true', async () => {
      await manager.storeConfigData('test-plugin', 'secret_key', 'my-secret', true);

      const retrieved = manager.getSecret('test-plugin', 'secret_key');
      expect(retrieved).toBe('my-secret');
    });
  });

  describe('Capability Lookup', () => {
    test('should find capability provider', () => {
      // Insert dns-external plugin
      db.insert(plugins)
        .values({
          id: 'dns-external',
          name: 'DNS External',
          version: '1.0.0',
          sourcePath: '/test/dns-external',
          manifestData: {},
        })
        .run();

      // Insert capability
      db.insert(capabilities)
        .values({
          pluginId: 'dns-external',
          capabilityName: 'dns_external',
          version: '1.0.0',
          data: {
            server: {
              ip: { primary: '10.0.10.10' },
              port: 53,
            },
          },
        })
        .run();

      const capability = manager.findCapabilityProvider('dns_external');

      expect(capability).toBeDefined();
      expect(capability?.pluginId).toBe('dns-external');
      expect(capability?.capabilityName).toBe('dns_external');
      expect(capability?.version).toBe('1.0.0');
      expect(capability?.data).toEqual({
        server: {
          ip: { primary: '10.0.10.10' },
          port: 53,
        },
      });
    });

    test('should return null for non-existent capability', () => {
      const capability = manager.findCapabilityProvider('nonexistent');
      expect(capability).toBeNull();
    });
  });

  describe('Parameter Resolution', () => {
    beforeEach(() => {
      // Add dns-external plugin for capability tests
      db.insert(plugins)
        .values({
          id: 'dns-external',
          name: 'DNS External',
          version: '1.0.0',
          sourcePath: '/test/dns-external',
          manifestData: {},
        })
        .run();

      // Add plugin config for $self: resolution
      db.insert(pluginConfigs)
        .values([
          { pluginId: 'test-plugin', key: 'domain', value: 'example.com', valueJson: null },
          { pluginId: 'test-plugin', key: 'port', value: '8080', valueJson: null },
        ])
        .run();

      // Add capability for $capability: resolution
      db.insert(capabilities)
        .values({
          pluginId: 'dns-external',
          capabilityName: 'dns_external',
          version: '1.0.0',
          data: {
            server: {
              ip: { primary: '10.0.10.10' },
            },
          },
        })
        .run();
    });

    test('should resolve $self: variables', async () => {
      const params = {
        url: 'https://$self:domain',
      };

      const resolved = await manager.resolveParameters('test-plugin', params);

      expect(resolved).toEqual({
        url: 'https://example.com',
      });
    });

    test('should resolve $system: variables', async () => {
      const params = {
        dns: '$system:dns.primary',
      };

      const resolved = await manager.resolveParameters('test-plugin', params);

      expect(resolved).toEqual({
        dns: '1.1.1.1',
      });
    });

    test('should resolve $capability: variables', async () => {
      const params = {
        dns_server: '$capability:dns_external.server.ip.primary',
      };

      const resolved = await manager.resolveParameters('test-plugin', params);

      expect(resolved).toEqual({
        dns_server: '10.0.10.10',
      });
    });

    test('should resolve variables in arrays', async () => {
      const params = {
        urls: ['https://$self:domain', 'http://$self:domain:$self:port'],
      };

      const resolved = await manager.resolveParameters('test-plugin', params);

      expect(resolved).toEqual({
        urls: ['https://example.com', 'http://example.com:8080'],
      });
    });

    test('should resolve nested objects', async () => {
      const params = {
        server: {
          host: '$self:domain',
          port: 443,
        },
      };

      const resolved = await manager.resolveParameters('test-plugin', params);

      expect(resolved).toEqual({
        server: {
          host: 'example.com',
          port: 443,
        },
      });
    });

    test('should throw error for unresolvable variables', async () => {
      const params = {
        invalid: '$self:nonexistent',
      };

      await expect(manager.resolveParameters('test-plugin', params)).rejects.toThrow(
        'Failed to resolve parameter',
      );
    });
  });

  describe('Secret Generation', () => {
    test('should generate TSIG key', () => {
      const key = manager.generateTSIGKey();

      expect(typeof key).toBe('string');
      expect(key.length).toBeGreaterThan(0);

      // Should be valid base64
      expect(() => atob(key)).not.toThrow();
    });

    test('should generate different TSIG keys', () => {
      const key1 = manager.generateTSIGKey();
      const key2 = manager.generateTSIGKey();

      expect(key1).not.toBe(key2);
    });

    test('should generate hex secret', () => {
      const secret = manager.generateSecret(32, 'hex');

      expect(typeof secret).toBe('string');
      expect(secret.length).toBe(64); // 32 bytes = 64 hex chars
      expect(/^[0-9a-f]+$/.test(secret)).toBe(true);
    });

    test('should generate base64 secret', () => {
      const secret = manager.generateSecret(32, 'base64');

      expect(typeof secret).toBe('string');
      expect(secret.length).toBeGreaterThan(0);

      // Should be valid base64
      expect(() => atob(secret)).not.toThrow();
    });

    test('should generate different secrets', () => {
      const secret1 = manager.generateSecret();
      const secret2 = manager.generateSecret();

      expect(secret1).not.toBe(secret2);
    });
  });

  describe('Initialization', () => {
    test('should require initialization before use', async () => {
      const uninitializedManager = new CrossPluginDataManager(db);

      // Should throw when trying to use secrets without initialization
      await expect(
        uninitializedManager.storeSecret('test-plugin', 'key', 'value'),
      ).rejects.toThrow('not initialized');
    });

    test('should work after initialization', async () => {
      const newManager = new CrossPluginDataManager(db);
      await newManager.initialize();

      // Should work now
      await newManager.storeSecret('test-plugin', 'key', 'value');

      // Verify secret was stored
      const retrieved = newManager.getSecret('test-plugin', 'key');
      expect(retrieved).toBe('value');
    });
  });
});
