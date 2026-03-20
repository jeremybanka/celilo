import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { closeDb, getDb } from '../db/client';
import { pluginConfigs, plugins, secrets } from '../db/schema';
import { encryptSecret } from '../secrets/encryption';
import { generateMasterKey, writeMasterKey } from '../secrets/master-key';
import { runCli } from './index';

const TEST_DB_PATH = `./test-cli-${Date.now()}-${Math.random()}.db`;
const TEST_PLUGIN_DIR = './test-cli-plugin';
const TEST_MASTER_KEY_PATH = './test-cli-master.key';

describe('CLI Integration', () => {
  beforeEach(async () => {
    // Set environment variables before any database access
    process.env.CONDUCTOR_DB_PATH = TEST_DB_PATH;
    process.env.CONDUCTOR_MASTER_KEY_PATH = TEST_MASTER_KEY_PATH;

    // Get database instance (will create using environment variable)
    const db = getDb();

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

    // Clean up test directories
    if (existsSync(TEST_PLUGIN_DIR)) {
      await rm(TEST_PLUGIN_DIR, { recursive: true });
    }

    // Create test plugin directory with manifest
    await mkdir(TEST_PLUGIN_DIR, { recursive: true });
    await writeFile(
      join(TEST_PLUGIN_DIR, 'manifest.yml'),
      `
id: test-plugin
name: Test Plugin
version: 1.0.0
description: Test plugin for CLI

secrets:
  declares:
    - name: api_key
      type: string
      required: true
      description: Test API key
`,
    );

    // Create master key for secret tests
    const masterKey = generateMasterKey();
    await writeMasterKey(masterKey, TEST_MASTER_KEY_PATH);
  });

  afterEach(async () => {
    // Close database connection
    closeDb();

    // Clean up files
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

    if (existsSync(TEST_PLUGIN_DIR)) {
      await rm(TEST_PLUGIN_DIR, { recursive: true });
    }

    if (existsSync(TEST_MASTER_KEY_PATH)) {
      await rm(TEST_MASTER_KEY_PATH);
    }

    // Clear environment variables
    process.env.CONDUCTOR_MASTER_KEY_PATH = undefined;
    process.env.CONDUCTOR_DB_PATH = undefined;
  });

  describe('help', () => {
    test('should display help with no arguments', async () => {
      const result = await runCli(['node', 'conductor']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Conductor - Home Lab Orchestration System');
      expect(result.message).toContain('Usage:');
      expect(result.message).toContain('plugin import');
      expect(result.message).toContain('plugin list');
    });

    test('should display help with help command', async () => {
      const result = await runCli(['node', 'conductor', 'help']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Conductor - Home Lab Orchestration System');
    });
  });

  describe('unknown commands', () => {
    test('should error on unknown command', async () => {
      const result = await runCli(['node', 'conductor', 'unknown']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Unknown command: unknown');
    });

    test('should error on unknown plugin subcommand', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'unknown']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Unknown plugin subcommand: unknown');
    });

    test('should error on plugin without subcommand', async () => {
      const result = await runCli(['node', 'conductor', 'plugin']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Plugin subcommand required');
    });
  });

  describe('plugin list', () => {
    test('should list no plugins when empty', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'list']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toBe('No plugins installed');
    });

    test('should list installed plugins', async () => {
      const db = getDb();
      // Insert test plugin
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('test-plugin', 'Test Plugin', '1.0.0', '/path', '{}')`,
      );

      const result = await runCli(['node', 'conductor', 'plugin', 'list']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('test-plugin');
      expect(result.message).toContain('v1.0.0');
      expect(result.message).toContain('IMPORTED');
    });

    test('should show plugin description', async () => {
      const db = getDb();
      db.$client.run(
        `INSERT INTO plugins (id, name, version, description, source_path, manifest_data) VALUES ('test-plugin', 'Test Plugin', '1.0.0', 'A test plugin', '/path', '{}')`,
      );

      const result = await runCli(['node', 'conductor', 'plugin', 'list']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('A test plugin');
    });

    test('should show plugin error if present', async () => {
      const db = getDb();
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data, error_message) VALUES ('test-plugin', 'Test Plugin', '1.0.0', '/path', '{}', 'Something went wrong')`,
      );

      const result = await runCli(['node', 'conductor', 'plugin', 'list']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Error: Something went wrong');
    });
  });

  describe('plugin config', () => {
    beforeEach(() => {
      const db = getDb();
      // Insert test plugin with variable declarations
      const manifestData = JSON.stringify({
        id: 'test-plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        variables: {
          declares: [
            { name: 'hostname', type: 'string', required: true },
            { name: 'ip', type: 'string', required: false },
          ],
        },
      });
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('test-plugin', 'Test Plugin', '1.0.0', '/path', '${manifestData}')`,
      );
    });

    test('should set config value', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'plugin',
        'config',
        'set',
        'test-plugin',
        'hostname',
        'myhost',
      ]);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Set config for test-plugin: hostname');

      // Verify in database
      const db = getDb();
      const config = db
        .select()
        .from(pluginConfigs)
        .where(eq(pluginConfigs.pluginId, 'test-plugin'))
        .get();
      expect(config?.key).toBe('hostname');
      expect(config?.value).toBe('myhost');
    });

    test('should update existing config value', async () => {
      const db = getDb();
      // Set initial value
      db.insert(pluginConfigs)
        .values({ pluginId: 'test-plugin', key: 'hostname', value: 'oldhost' })
        .run();

      const result = await runCli([
        'node',
        'conductor',
        'plugin',
        'config',
        'set',
        'test-plugin',
        'hostname',
        'newhost',
      ]);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Set config for test-plugin: hostname');

      // Verify update
      const config = db
        .select()
        .from(pluginConfigs)
        .where(eq(pluginConfigs.pluginId, 'test-plugin'))
        .get();
      expect(config?.value).toBe('newhost');
    });

    test('should error on invalid config key', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'plugin',
        'config',
        'set',
        'test-plugin',
        'invalid_key',
        'value',
      ]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Invalid config key');
      expect(result.error).toContain('Valid keys: hostname');
    });

    test('should error on missing plugin for config set', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'plugin',
        'config',
        'set',
        'nonexistent',
        'key',
        'value',
      ]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Plugin not found: nonexistent');
    });

    test('should get specific config value', async () => {
      const db = getDb();
      db.insert(pluginConfigs)
        .values({ pluginId: 'test-plugin', key: 'hostname', value: 'myhost' })
        .run();

      const result = await runCli([
        'node',
        'conductor',
        'plugin',
        'config',
        'get',
        'test-plugin',
        'hostname',
      ]);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toBe('hostname = myhost');
    });

    test('should get all config values', async () => {
      const db = getDb();
      db.insert(pluginConfigs)
        .values([
          { pluginId: 'test-plugin', key: 'hostname', value: 'myhost' },
          { pluginId: 'test-plugin', key: 'ip', value: '192.168.0.50' },
        ])
        .run();

      const result = await runCli(['node', 'conductor', 'plugin', 'config', 'get', 'test-plugin']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('hostname = myhost');
      expect(result.message).toContain('ip = 192.168.0.50');
    });

    test('should error on missing config key', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'plugin',
        'config',
        'get',
        'test-plugin',
        'missing',
      ]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Config key not found: missing');
    });

    test('should show message when no config set', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'config', 'get', 'test-plugin']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('No configuration set for test-plugin');
    });

    test('should error on insufficient args for config set', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'config', 'set', 'test-plugin']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Missing required arguments');
    });

    test('should error on missing config action', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'config']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Config action required');
    });
  });

  describe('secret set', () => {
    beforeEach(() => {
      const db = getDb();
      // Insert test plugin with secrets manifest
      const manifestData = JSON.stringify({
        id: 'test-plugin',
        name: 'Test Plugin',
        version: '1.0.0',
        secrets: {
          declares: [
            {
              name: 'api_key',
              type: 'string',
              required: true,
              description: 'Test API key',
            },
          ],
        },
      });
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('test-plugin', 'Test Plugin', '1.0.0', '/path', ?)`,
        [manifestData],
      );
    });

    test('should set encrypted secret', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'secret',
        'set',
        'test-plugin',
        'api_key',
        'secret123',
      ]);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Set secret for test-plugin: api_key');

      // Verify in database
      const db = getDb();
      const secret = db.select().from(secrets).where(eq(secrets.pluginId, 'test-plugin')).get();
      expect(secret?.name).toBe('api_key');
      expect(secret?.encryptedValue).toBeDefined();
      expect(secret?.iv).toBeDefined();
      expect(secret?.authTag).toBeDefined();
      // Ensure it's encrypted (not plaintext)
      expect(secret?.encryptedValue).not.toBe('secret123');
    });

    test('should update existing secret', async () => {
      const db = getDb();
      // Set initial secret
      const masterKey = generateMasterKey();
      const encrypted = encryptSecret('oldsecret', masterKey);
      db.insert(secrets)
        .values({
          pluginId: 'test-plugin',
          name: 'api_key',
          encryptedValue: encrypted.encryptedValue,
          iv: encrypted.iv,
          authTag: encrypted.authTag,
        })
        .run();

      const result = await runCli([
        'node',
        'conductor',
        'secret',
        'set',
        'test-plugin',
        'api_key',
        'newsecret',
      ]);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Updated secret for test-plugin');

      // Verify update
      const secret = db.select().from(secrets).where(eq(secrets.pluginId, 'test-plugin')).get();
      // New encrypted value should be different
      expect(secret?.encryptedValue).not.toBe(encrypted.encryptedValue);
    });

    test('should error on missing plugin for secret set', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'secret',
        'set',
        'nonexistent',
        'key',
        'value',
      ]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Plugin not found: nonexistent');
    });

    test('should error on invalid secret name', async () => {
      const result = await runCli([
        'node',
        'conductor',
        'secret',
        'set',
        'test-plugin',
        'invalid_secret_name',
        'value',
      ]);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain("Invalid secret 'invalid_secret_name'");
      expect(result.error).toContain('Valid secrets: api_key');
    });

    test('should error on insufficient args', async () => {
      const result = await runCli(['node', 'conductor', 'secret', 'set', 'test-plugin']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Missing required arguments');
    });
  });

  describe('plugin import', () => {
    test('should error on missing path', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'import']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Missing required arguments');
    });

    test('should error on non-existent path', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'import', './nonexistent']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('does not exist');
    });

    test('should import valid plugin', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'import', TEST_PLUGIN_DIR]);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Successfully imported plugin: test-plugin');

      // Verify in database
      const db = getDb();
      const plugin = db.select().from(plugins).where(eq(plugins.id, 'test-plugin')).get();
      expect(plugin?.name).toBe('Test Plugin');
      expect(plugin?.version).toBe('1.0.0');
    });
  });

  describe('plugin generate', () => {
    beforeEach(async () => {
      const db = getDb();
      // Insert test plugin
      db.$client.run(
        `INSERT INTO plugins (id, name, version, source_path, manifest_data) VALUES ('test-plugin', 'Test Plugin', '1.0.0', '${TEST_PLUGIN_DIR}', '{}')`,
      );

      // Add config
      db.insert(pluginConfigs)
        .values({ pluginId: 'test-plugin', key: 'hostname', value: 'testhost' })
        .run();

      // Create template directory
      await mkdir(join(TEST_PLUGIN_DIR, 'terraform'), { recursive: true });
      await writeFile(
        join(TEST_PLUGIN_DIR, 'terraform', 'main.tf.tpl'),
        'hostname = "$self:hostname"',
      );
    });

    test('should generate templates', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'generate', 'test-plugin']);

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.message).toContain('Successfully generated 1 files');
      expect(result.message).toContain('terraform/main.tf');
    });

    test('should error on missing plugin', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'generate', 'nonexistent']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Plugin not found: nonexistent');
    });

    test('should error on insufficient args', async () => {
      const result = await runCli(['node', 'conductor', 'plugin', 'generate']);

      expect(result.success).toBe(false);
      if (result.success) return;
      expect(result.error).toContain('Missing required arguments');
    });
  });
});
