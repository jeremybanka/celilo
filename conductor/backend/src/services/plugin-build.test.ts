import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createDbClient } from '../db/client';
import { pluginBuilds, plugins } from '../db/schema';
import {
  buildPluginFromSource,
  getPluginBuildStatus,
  verifyArtifactsExist,
} from './plugin-build';

const TEST_DB_PATH = './test-plugin-build.db';
const TEST_PLUGIN_DIR = './test-plugin-build-dir';

describe('Plugin Build Service', () => {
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
      CREATE TABLE IF NOT EXISTS plugin_builds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        plugin_id TEXT NOT NULL,
        version TEXT NOT NULL,
        built_at INTEGER NOT NULL DEFAULT (unixepoch()),
        artifacts TEXT NOT NULL,
        environment TEXT,
        status TEXT NOT NULL,
        build_log TEXT,
        FOREIGN KEY (plugin_id) REFERENCES plugins(id) ON DELETE CASCADE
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

    // Clean up test plugin directory
    if (existsSync(TEST_PLUGIN_DIR)) {
      await rm(TEST_PLUGIN_DIR, { recursive: true });
    }
  });

  describe('buildPluginFromSource', () => {
    test('should return error if plugin not found', async () => {
      const result = await buildPluginFromSource('nonexistent', db);

      expect(result.success).toBe(false);
      expect(result.error).toContain('Plugin not found');
    });

    test('should return error if plugin has no build section', async () => {
      db.insert(plugins)
        .values({
          id: 'no-build',
          name: 'No Build Plugin',
          version: '1.0.0',
          sourcePath: '/test/no-build',
          manifestData: {
            id: 'no-build',
            name: 'No Build Plugin',
            version: '1.0.0',
          },
        })
        .run();

      const result = await buildPluginFromSource('no-build', db);

      expect(result.success).toBe(false);
      expect(result.error).toContain('does not have a build section');
    });

    test('should detect Nix environment from flake.nix', async () => {
      // Create test plugin directory with flake.nix
      await mkdir(TEST_PLUGIN_DIR, { recursive: true });
      await mkdir(`${TEST_PLUGIN_DIR}/build`, { recursive: true });
      await writeFile(`${TEST_PLUGIN_DIR}/flake.nix`, '# Nix flake');
      await writeFile(
        `${TEST_PLUGIN_DIR}/build/playbook.yml`,
        `---
- name: Test build
  hosts: localhost
  gather_facts: false
  tasks:
    - name: Debug message
      ansible.builtin.debug:
        msg: "Nix build test"
`,
      );

      db.insert(plugins)
        .values({
          id: 'nix-plugin',
          name: 'Nix Plugin',
          version: '1.0.0',
          sourcePath: TEST_PLUGIN_DIR,
          manifestData: {
            id: 'nix-plugin',
            name: 'Nix Plugin',
            version: '1.0.0',
            build: {
              script: 'build/playbook.yml',
            },
          },
        })
        .run();

      // Mock console.log to capture output
      const consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      const result = await buildPluginFromSource('nix-plugin', db);

      // Verify Nix detection or fallback message was logged
      // If nix is available: "ℹ Entering Nix environment"
      // If nix not available: "⚠️  flake.nix detected but nix command not available"
      const logCalls = consoleLogSpy.mock.calls.map(call => call[0]);
      const hasNixMessage = logCalls.some(msg =>
        msg.includes('Nix environment') || msg.includes('flake.nix detected')
      );
      expect(hasNixMessage).toBe(true);

      consoleLogSpy.mockRestore();

      // Build result depends on whether Nix is installed
      // We're just testing that detection happens (message logged)
    }, 10000); // 10 second timeout

    test('should record build metadata in database', async () => {
      await mkdir(TEST_PLUGIN_DIR, { recursive: true });
      await mkdir(`${TEST_PLUGIN_DIR}/build`, { recursive: true });
      await writeFile(
        `${TEST_PLUGIN_DIR}/build/playbook.yml`,
        `---
- name: Quick test build
  hosts: localhost
  gather_facts: false
  tasks:
    - name: Echo message
      ansible.builtin.debug:
        msg: "Build test"
`,
      );

      db.insert(plugins)
        .values({
          id: 'record-test',
          name: 'Record Test',
          version: '1.0.0',
          sourcePath: TEST_PLUGIN_DIR,
          manifestData: {
            id: 'record-test',
            name: 'Record Test',
            version: '1.0.0',
            build: {
              script: 'build/playbook.yml',
            },
          },
        })
        .run();

      const result = await buildPluginFromSource('record-test', db);

      // Build should succeed (simple debug task)
      expect(result.success).toBe(true);

      // Verify build metadata was recorded
      const buildRecord = await db
        .select()
        .from(pluginBuilds)
        .where(eq(pluginBuilds.pluginId, 'record-test'))
        .get();

      expect(buildRecord).toBeDefined();
      expect(buildRecord?.pluginId).toBe('record-test');
      expect(buildRecord?.version).toBe('1.0.0');
      expect(buildRecord?.status).toBe('success');
      expect(buildRecord?.environment).toBe('system'); // No flake.nix
    }, 10000); // 10 second timeout for ansible execution
  });

  describe('getPluginBuildStatus', () => {
    test('should return null if plugin never built', async () => {
      const status = await getPluginBuildStatus('never-built', db);

      expect(status).toBeNull();
    });

    test('should return latest build status', async () => {
      // Create plugin first (for foreign key)
      db.insert(plugins)
        .values({
          id: 'test-plugin',
          name: 'Test Plugin',
          version: '1.0.0',
          sourcePath: '/test/plugin',
          manifestData: {
            id: 'test-plugin',
            name: 'Test Plugin',
            version: '1.0.0',
          },
        })
        .run();

      db.insert(pluginBuilds)
        .values({
          pluginId: 'test-plugin',
          version: '1.0.0',
          artifacts: ['/path/to/artifact'],
          status: 'success',
          buildLog: 'Build completed',
          environment: 'nix',
        })
        .run();

      const status = await getPluginBuildStatus('test-plugin', db);

      expect(status).toBeDefined();
      expect(status?.status).toBe('success');
      expect(status?.artifacts).toEqual(['/path/to/artifact']);
      expect(status?.buildLog).toBe('Build completed');
    });
  });

  describe('verifyArtifactsExist', () => {
    test('should return true if all artifacts exist', async () => {
      // Create test artifact
      await mkdir(TEST_PLUGIN_DIR, { recursive: true });
      const artifactPath = `${TEST_PLUGIN_DIR}/artifact.txt`;
      await writeFile(artifactPath, 'test');

      const result = verifyArtifactsExist([artifactPath]);

      expect(result).toBe(true);
    });

    test('should return false if any artifact missing', async () => {
      const result = verifyArtifactsExist(['/nonexistent/artifact.txt']);

      expect(result).toBe(false);
    });

    test('should handle multiple artifacts', async () => {
      await mkdir(TEST_PLUGIN_DIR, { recursive: true });
      const artifact1 = `${TEST_PLUGIN_DIR}/artifact1.txt`;
      const artifact2 = `${TEST_PLUGIN_DIR}/artifact2.txt`;
      await writeFile(artifact1, 'test1');
      await writeFile(artifact2, 'test2');

      const result = verifyArtifactsExist([artifact1, artifact2]);

      expect(result).toBe(true);
    });

    test('should return false if any artifact in list is missing', async () => {
      await mkdir(TEST_PLUGIN_DIR, { recursive: true });
      const artifact1 = `${TEST_PLUGIN_DIR}/exists.txt`;
      await writeFile(artifact1, 'test');

      const result = verifyArtifactsExist([
        artifact1,
        '/nonexistent/missing.txt',
      ]);

      expect(result).toBe(false);
    });
  });
});
