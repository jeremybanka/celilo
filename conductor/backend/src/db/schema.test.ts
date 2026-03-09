import { existsSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDbClient } from './client';
import { capabilities, pluginConfigs, plugins, secrets } from './schema';
import type { NewCapability, NewPlugin, NewPluginConfig, NewSecret } from './schema';

describe('Database Schema', () => {
  let db: ReturnType<typeof createDbClient>;
  let testDbPath: string;

  beforeEach(async () => {
    // Create unique database path for each test
    testDbPath = `./test-conductor-${Date.now()}-${Math.random()}.db`;

    // Create fresh database
    db = createDbClient({ path: testDbPath });

    // Create tables manually for testing (no migrations yet)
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
  });

  afterEach(async () => {
    db.$client.close();
    if (existsSync(testDbPath)) {
      await unlink(testDbPath);
    }
    // Clean up WAL and SHM files
    const walPath = `${testDbPath}-wal`;
    const shmPath = `${testDbPath}-shm`;
    if (existsSync(walPath)) {
      await unlink(walPath);
    }
    if (existsSync(shmPath)) {
      await unlink(shmPath);
    }
  });

  test('should create a plugin', () => {
    const newPlugin: NewPlugin = {
      id: 'homebridge',
      name: 'Homebridge',
      version: '1.0.0',
      description: 'HomeKit bridge',
      sourcePath: '/data/plugins/homebridge',
      manifestData: { id: 'homebridge', requires: {} },
    };

    const result = db.insert(plugins).values(newPlugin).returning().get();

    expect(result).toBeDefined();
    expect(result.id).toBe('homebridge');
    expect(result.name).toBe('Homebridge');
    expect(result.state).toBe('IMPORTED');
  });

  test('should create plugin config', () => {
    // Insert plugin first
    const newPlugin: NewPlugin = {
      id: 'homebridge',
      name: 'Homebridge',
      version: '1.0.0',
      sourcePath: '/data/plugins/homebridge',
      manifestData: {},
    };
    db.insert(plugins).values(newPlugin).run();

    // Insert config
    const newConfig: NewPluginConfig = {
      pluginId: 'homebridge',
      key: 'container_ip',
      value: '192.168.0.50',
    };

    const result = db.insert(pluginConfigs).values(newConfig).returning().get();

    expect(result).toBeDefined();
    expect(result.pluginId).toBe('homebridge');
    expect(result.key).toBe('container_ip');
    expect(result.value).toBe('192.168.0.50');
  });

  test('should create capability', () => {
    // Insert plugin first
    const newPlugin: NewPlugin = {
      id: 'dns-external',
      name: 'DNS External',
      version: '1.0.0',
      sourcePath: '/data/plugins/dns-external',
      manifestData: {},
    };
    db.insert(plugins).values(newPlugin).run();

    // Insert capability
    const newCapability: NewCapability = {
      pluginId: 'dns-external',
      capabilityName: 'dns_external',
      version: '1.0.0',
      data: {
        nameserver: 'ns1.example.com',
        zone: 'example.com',
      },
    };

    const result = db.insert(capabilities).values(newCapability).returning().get();

    expect(result).toBeDefined();
    expect(result.capabilityName).toBe('dns_external');
    expect(result.data).toEqual({
      nameserver: 'ns1.example.com',
      zone: 'example.com',
    });
  });

  test('should create secret', () => {
    // Insert plugin first
    const newPlugin: NewPlugin = {
      id: 'dns-external',
      name: 'DNS External',
      version: '1.0.0',
      sourcePath: '/data/plugins/dns-external',
      manifestData: {},
    };
    db.insert(plugins).values(newPlugin).run();

    // Insert secret
    const newSecret: NewSecret = {
      pluginId: 'dns-external',
      name: 'tsig_key',
      encryptedValue: 'encrypted_data_here',
      iv: 'initialization_vector',
      authTag: 'authentication_tag',
    };

    const result = db.insert(secrets).values(newSecret).returning().get();

    expect(result).toBeDefined();
    expect(result.name).toBe('tsig_key');
    expect(result.encryptedValue).toBe('encrypted_data_here');
  });

  test('should cascade delete plugin configs when plugin is deleted', () => {
    // Insert plugin
    const newPlugin: NewPlugin = {
      id: 'homebridge',
      name: 'Homebridge',
      version: '1.0.0',
      sourcePath: '/data/plugins/homebridge',
      manifestData: {},
    };
    db.insert(plugins).values(newPlugin).run();

    // Insert config
    const newConfig: NewPluginConfig = {
      pluginId: 'homebridge',
      key: 'container_ip',
      value: '192.168.0.50',
    };
    db.insert(pluginConfigs).values(newConfig).run();

    // Delete plugin
    db.delete(plugins)
      .where(eq(plugins.id, 'homebridge'))
      .run();

    // Config should be deleted
    const configs = db.select().from(pluginConfigs).all();
    expect(configs).toHaveLength(0);
  });
});
