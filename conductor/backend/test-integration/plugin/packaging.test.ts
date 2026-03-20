import { Database } from 'bun:sqlite';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Plugin Packaging and Integrity', () => {
  let ctx: IntegrationTestContext;
  const pluginPath = './test-fixtures/plugins/artifact-test';
  const pluginId = 'artifact-test';
  const packagePath = '/tmp/conductor/artifact-test-packaging.netapp';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();

    // Create /tmp/conductor directory for package output
    const tmpConductor = '/tmp/conductor';
    if (!existsSync(tmpConductor)) {
      mkdirSync(tmpConductor, { recursive: true });
    }

    // Clean up any existing test package
    if (existsSync(packagePath)) {
      rmSync(packagePath);
    }
  });

  afterEach(async () => {
    // Cleanup test package
    if (existsSync(packagePath)) {
      rmSync(packagePath);
    }

    await ctx.cleanup();
  });

  describe('package building', () => {
    test('builds .netapp package', () => {
      const output = runCli(ctx.cli, `package ${pluginPath} --output ${packagePath}`);

      expect(output).toContain('artifact-test-packaging.netapp');
      expect(existsSync(packagePath)).toBe(true);
    });

    test('imports from .netapp package', () => {
      // Build package
      runCli(ctx.cli, `package ${pluginPath} --output ${packagePath}`);

      // Import from package
      const output = runCli(ctx.cli, `plugin import ${packagePath}`);

      expect(output).toContain(pluginId);

      // Verify plugin is listed
      const listOutput = runCli(ctx.cli, 'plugin list');
      expect(listOutput).toContain(pluginId);
    });

    test('package includes build artifacts', () => {
      // Create build artifacts
      const buildDir = join(pluginPath, 'build');
      if (!existsSync(buildDir)) {
        mkdirSync(buildDir, { recursive: true });
      }
      execSync(`echo "test binary content" > ${buildDir}/test-binary`, {
        stdio: 'pipe',
      });
      execSync(`echo '{"version": "1.0.0"}' > ${buildDir}/test-config.json`, { stdio: 'pipe' });

      // Build package
      runCli(ctx.cli, `package ${pluginPath} --output ${packagePath}`);

      // Verify artifacts in tarball
      const tarContents = execSync(`tar -tzf ${packagePath}`, {
        encoding: 'utf-8',
        stdio: 'pipe',
      });

      expect(tarContents).toContain('build/test-binary');
      expect(tarContents).toContain('build/test-config.json');

      // Cleanup artifacts
      execSync(`rm -f ${buildDir}/test-binary ${buildDir}/test-config.json`, {
        stdio: 'pipe',
      });
    });

    test('package includes checksums for artifacts', () => {
      // Create build artifacts
      const buildDir = join(pluginPath, 'build');
      if (!existsSync(buildDir)) {
        mkdirSync(buildDir, { recursive: true });
      }
      execSync(`echo "test binary" > ${buildDir}/test-binary`, {
        stdio: 'pipe',
      });

      // Build package
      runCli(ctx.cli, `package ${pluginPath} --output ${packagePath}`);

      // Extract and verify checksums
      const checksumsJson = execSync(`tar -xzOf ${packagePath} checksums.json`, {
        encoding: 'utf-8',
        stdio: 'pipe',
      });
      const checksums = JSON.parse(checksumsJson);

      expect(checksums.files).toHaveProperty('build/test-binary');
      expect(typeof checksums.files['build/test-binary']).toBe('string');

      // Cleanup
      execSync(`rm -f ${buildDir}/test-binary`, { stdio: 'pipe' });
    });
  });

  describe('plugin removal', () => {
    beforeEach(() => {
      // Import plugin
      runCli(ctx.cli, `plugin import ${pluginPath}`);
      // Configure plugin
      runCli(ctx.cli, `plugin config set ${pluginId} hostname test-host`);
    });

    test('removes plugin successfully', () => {
      runCli(ctx.cli, `plugin remove ${pluginId}`);

      const listOutput = runCli(ctx.cli, 'plugin list');

      expect(listOutput).not.toContain(pluginId);
    });

    test('operations fail after removal', () => {
      runCli(ctx.cli, `plugin remove ${pluginId}`);

      // Config get should fail
      expect(() => {
        runCli(ctx.cli, `plugin config get ${pluginId}`);
      }).toThrow();

      // Config set should fail
      expect(() => {
        runCli(ctx.cli, `plugin config set ${pluginId} hostname test`);
      }).toThrow();

      // Generate should fail
      expect(() => {
        runCli(ctx.cli, `plugin generate ${pluginId}`);
      }).toThrow();
    });
  });

  describe('integrity auditing', () => {
    beforeEach(() => {
      // Build and import from package (has integrity data)
      runCli(ctx.cli, `package ${pluginPath} --output ${packagePath}`);
      runCli(ctx.cli, `plugin import ${packagePath}`);
    });

    test('audit passes on clean plugin', () => {
      const output = runCli(ctx.cli, `plugin audit ${pluginId}`);

      expect(output).toContain('passed integrity check');
      expect(output).toContain('No violations found');
    });

    test('audit detects modified files', () => {
      // Get plugin path
      const pluginPathQuery = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      // Modify a file
      execSync(`echo "# TAMPERED" >> "${pluginPathQuery}/manifest.yml"`, {
        stdio: 'pipe',
      });

      // Audit should fail
      expect(() => {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      }).toThrow();

      // Check error message
      try {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      } catch (error: unknown) {
        const message = (error as Error).message;
        expect(message).toContain('failed integrity check');
        expect(message).toContain('[MODIFIED]');
        expect(message).toContain('manifest.yml');
      }
    });

    test('audit detects missing files', () => {
      // Get plugin path
      const pluginPathQuery = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      // Delete a file
      execSync(`rm "${pluginPathQuery}/manifest.yml"`, { stdio: 'pipe' });

      // Audit should fail
      expect(() => {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      }).toThrow();

      // Check error message
      try {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      } catch (error: unknown) {
        const message = (error as Error).message;
        expect(message).toContain('failed integrity check');
        expect(message).toContain('[MISSING]');
        expect(message).toContain('manifest.yml');
      }
    });

    test('audit detects extra files', () => {
      // Get plugin path
      const pluginPathQuery = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      // Add an extra file
      execSync(`echo "malicious" > "${pluginPathQuery}/backdoor.sh"`, {
        stdio: 'pipe',
      });

      // Audit should fail
      expect(() => {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      }).toThrow();

      // Check error message
      try {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      } catch (error: unknown) {
        const message = (error as Error).message;
        expect(message).toContain('failed integrity check');
        expect(message).toContain('[EXTRA]');
        expect(message).toContain('backdoor.sh');
      }
    });

    test('audit passes for directory import with checksums', () => {
      // Remove and import from directory
      runCli(ctx.cli, `plugin remove ${pluginId}`);
      runCli(ctx.cli, `plugin import ${pluginPath}`);

      // Audit should succeed - directory imports now have checksums calculated during import
      const output = runCli(ctx.cli, `plugin audit ${pluginId}`);
      expect(output).toContain('passed integrity check');
      expect(output).toContain('No violations found');

      // Verify integrity data was stored (checksums but no signature)
      const db = new Database(ctx.dbPath);
      try {
        const integrity = db
          .prepare('SELECT checksums, signature FROM plugin_integrity WHERE plugin_id = ?')
          .get(pluginId) as { checksums: string; signature: string | null } | undefined;

        expect(integrity).toBeDefined();
        if (integrity) {
          const checksums = JSON.parse(integrity.checksums);
          expect(Object.keys(checksums).length).toBeGreaterThan(0);
          // Directory imports have no signature
          expect(integrity.signature).toBeNull();
        }
      } finally {
        db.close();
      }
    });
  });

  describe('build artifacts integrity', () => {
    const buildDir = join(pluginPath, 'build');

    beforeEach(() => {
      // Create build artifacts
      if (!existsSync(buildDir)) {
        mkdirSync(buildDir, { recursive: true });
      }
      execSync(`echo "binary content" > ${buildDir}/test-binary`, {
        stdio: 'pipe',
      });
      execSync(`echo '{"config": "test"}' > ${buildDir}/test-config.json`, {
        stdio: 'pipe',
      });

      // Build and import package
      runCli(ctx.cli, `package ${pluginPath} --output ${packagePath}`);
      runCli(ctx.cli, `plugin import ${packagePath}`);
    });

    afterEach(() => {
      // Cleanup build artifacts
      if (existsSync(`${buildDir}/test-binary`)) {
        execSync(`rm ${buildDir}/test-binary`, { stdio: 'pipe' });
      }
      if (existsSync(`${buildDir}/test-config.json`)) {
        execSync(`rm ${buildDir}/test-config.json`, { stdio: 'pipe' });
      }
    });

    test('artifacts are extracted on import', () => {
      // Get plugin path
      const pluginPathQuery = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      expect(existsSync(`${pluginPathQuery}/build/test-binary`)).toBe(true);
      expect(existsSync(`${pluginPathQuery}/build/test-config.json`)).toBe(true);
    });

    test('audit passes on clean artifacts', () => {
      const output = runCli(ctx.cli, `plugin audit ${pluginId}`);

      expect(output).toContain('passed integrity check');
      expect(output).toContain('No violations found');
    });

    test('audit detects tampered artifacts', () => {
      // Get plugin path
      const pluginPathQuery = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      // Tamper with artifact
      execSync(`echo "TAMPERED" >> ${pluginPathQuery}/build/test-binary`, {
        stdio: 'pipe',
      });

      // Audit should fail
      expect(() => {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      }).toThrow();

      // Check error message
      try {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      } catch (error: unknown) {
        const message = (error as Error).message;
        expect(message).toContain('failed integrity check');
        expect(message).toContain('[MODIFIED]');
        expect(message).toContain('build/test-binary');
      }
    });

    test('audit detects missing artifacts', () => {
      // Get plugin path
      const pluginPathQuery = execSync(
        `sqlite3 ${ctx.dbPath} "SELECT source_path FROM plugins WHERE id='${pluginId}';"`,
        { encoding: 'utf-8', stdio: 'pipe' },
      ).trim();

      // Remove artifact
      execSync(`rm ${pluginPathQuery}/build/test-binary`, { stdio: 'pipe' });

      // Audit should fail
      expect(() => {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      }).toThrow();

      // Check error message
      try {
        runCli(ctx.cli, `plugin audit ${pluginId}`);
      } catch (error: unknown) {
        const message = (error as Error).message;
        expect(message).toContain('failed integrity check');
        expect(message).toContain('[MISSING]');
        expect(message).toContain('build/test-binary');
      }
    });
  });
});
