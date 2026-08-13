/**
 * Module packaging and integrity tests.
 *
 * Originally written against `runCli()` (the legacy per-command spawn
 * pattern), which hung the test runner due to orphaned bun processes
 * — see CLAUDE.md "Integration Test Process Management". Ported to
 * `CLIContext` per the project's documented integration test pattern,
 * which spawns one persistent CLI process per test and reuses it.
 */

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { CLIContext } from '../../src/test-utils/cli-context';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('Module Packaging and Integrity', () => {
  let ctx: IntegrationTestContext;
  let cli: CLIContext;
  const modulePath = './test-fixtures/modules/artifact-test';
  const moduleId = 'artifact-test';

  /**
   * The module's stored source_path, read straight from the test DB.
   *
   * Was `execSync("sqlite3 ...")`, which meant seven tests here silently
   * required the sqlite3 CLI — absent on the `native` CI runner, so they all
   * failed the moment this suite started gating PRs (celilo#703). bun:sqlite is
   * already a dependency and needs no external binary.
   */
  const storedSourcePath = (): string => {
    const db = new Database(ctx.dbPath, { readonly: true });
    try {
      const row = db.prepare('SELECT source_path FROM modules WHERE id = ?').get(moduleId) as
        | { source_path: string }
        | undefined;
      if (!row) throw new Error(`no modules row for '${moduleId}'`);
      return row.source_path;
    } finally {
      db.close();
    }
  };

  const packagePath = '/tmp/celilo/artifact-test-packaging.netapp';

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
    cli = await CLIContext.create('src/cli/index.ts', {
      CELILO_DB_PATH: ctx.dbPath,
      CELILO_DATA_DIR: ctx.dataDir,
    });

    // Create /tmp/celilo directory for package output
    const tmpCelilo = '/tmp/celilo';
    if (!existsSync(tmpCelilo)) {
      mkdirSync(tmpCelilo, { recursive: true });
    }

    // Clean up any existing test package
    if (existsSync(packagePath)) {
      rmSync(packagePath);
    }
  });

  afterEach(async () => {
    await cli.dispose();

    if (existsSync(packagePath)) {
      rmSync(packagePath);
    }

    await ctx.cleanup();
  });

  describe('package building', () => {
    test('builds .netapp package', async () => {
      const result = await cli.run(`package ${modulePath} --output ${packagePath}`);
      result.expectSuccess();

      expect(result.stdout).toContain('artifact-test-packaging.netapp');
      expect(existsSync(packagePath)).toBe(true);
    });

    test('imports from .netapp package', async () => {
      (await cli.run(`package ${modulePath} --output ${packagePath}`)).expectSuccess();

      const importResult = await cli.run(`module import ${packagePath}`);
      importResult.expectSuccess();
      expect(importResult.stdout).toContain(moduleId);

      const listResult = await cli.run('module list');
      listResult.expectSuccess();
      expect(listResult.stdout).toContain(moduleId);
    });

    test('package includes build artifacts', async () => {
      // Create build artifacts
      const buildDir = join(modulePath, 'build');
      if (!existsSync(buildDir)) {
        mkdirSync(buildDir, { recursive: true });
      }
      execSync(`echo "test binary content" > ${buildDir}/test-binary`, { stdio: 'pipe' });
      execSync(`echo '{"version": "1.0.0"}' > ${buildDir}/test-config.json`, { stdio: 'pipe' });

      try {
        (await cli.run(`package ${modulePath} --output ${packagePath}`)).expectSuccess();

        const tarContents = execSync(`tar -tzf ${packagePath}`, {
          encoding: 'utf-8',
          stdio: 'pipe',
        });

        expect(tarContents).toContain('build/test-binary');
        expect(tarContents).toContain('build/test-config.json');
      } finally {
        execSync(`rm -f ${buildDir}/test-binary ${buildDir}/test-config.json`, { stdio: 'pipe' });
      }
    });

    test('package includes checksums for artifacts', async () => {
      const buildDir = join(modulePath, 'build');
      if (!existsSync(buildDir)) {
        mkdirSync(buildDir, { recursive: true });
      }
      execSync(`echo "test binary" > ${buildDir}/test-binary`, { stdio: 'pipe' });

      try {
        (await cli.run(`package ${modulePath} --output ${packagePath}`)).expectSuccess();

        const checksumsJson = execSync(`tar -xzOf ${packagePath} checksums.json`, {
          encoding: 'utf-8',
          stdio: 'pipe',
        });
        const checksums = JSON.parse(checksumsJson);

        expect(checksums.files).toHaveProperty('build/test-binary');
        expect(typeof checksums.files['build/test-binary']).toBe('string');
      } finally {
        execSync(`rm -f ${buildDir}/test-binary`, { stdio: 'pipe' });
      }
    });
  });

  describe('module removal', () => {
    beforeEach(async () => {
      (await cli.run(`module import ${modulePath}`)).expectSuccess();
      (await cli.run(`module config set ${moduleId} hostname test-host`)).expectSuccess();
    });

    test('removes module successfully', async () => {
      (await cli.run(`module remove ${moduleId}`)).expectSuccess();

      const listResult = await cli.run('module list');
      listResult.expectSuccess();
      expect(listResult.stdout).not.toContain(moduleId);
    });

    test('operations fail after removal', async () => {
      (await cli.run(`module remove ${moduleId}`)).expectSuccess();

      // Config get should fail
      const getResult = await cli.run(`module config get ${moduleId}`);
      expect(getResult.exitCode).not.toBe(0);

      // Config set should fail
      const setResult = await cli.run(`module config set ${moduleId} hostname test`);
      expect(setResult.exitCode).not.toBe(0);

      // Generate should fail
      const genResult = await cli.run(`module generate ${moduleId}`);
      expect(genResult.exitCode).not.toBe(0);
    });
  });

  describe('integrity auditing', () => {
    beforeEach(async () => {
      // Build and import from package (so integrity data is recorded)
      (await cli.run(`package ${modulePath} --output ${packagePath}`)).expectSuccess();
      (await cli.run(`module import ${packagePath}`)).expectSuccess();
    });

    test('audit passes on clean module', async () => {
      const result = await cli.run(`module audit ${moduleId}`);
      result.expectSuccess();

      // Read both streams deliberately: `module audit` reports findings
      // through the log helpers (stderr) as well as its result (stdout), and
      // this asserts the finding text regardless of which carried it.
      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('passed integrity check');
      expect(combined).toContain('No violations found');
    });

    test('audit detects modified files', async () => {
      const sourcePath = storedSourcePath();

      execSync(`echo "# TAMPERED" >> "${sourcePath}/manifest.yml"`, { stdio: 'pipe' });

      const result = await cli.run(`module audit ${moduleId}`);
      expect(result.exitCode).not.toBe(0);

      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('failed integrity check');
      expect(combined).toContain('[MODIFIED]');
      expect(combined).toContain('manifest.yml');
    });

    test('audit detects missing files', async () => {
      const sourcePath = storedSourcePath();

      execSync(`rm "${sourcePath}/manifest.yml"`, { stdio: 'pipe' });

      const result = await cli.run(`module audit ${moduleId}`);
      expect(result.exitCode).not.toBe(0);

      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('failed integrity check');
      expect(combined).toContain('[MISSING]');
      expect(combined).toContain('manifest.yml');
    });

    test('audit detects extra files', async () => {
      const sourcePath = storedSourcePath();

      execSync(`echo "malicious" > "${sourcePath}/backdoor.sh"`, { stdio: 'pipe' });

      const result = await cli.run(`module audit ${moduleId}`);
      expect(result.exitCode).not.toBe(0);

      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('failed integrity check');
      expect(combined).toContain('[EXTRA]');
      expect(combined).toContain('backdoor.sh');
    });

    test('audit passes for directory import with signed checksums', async () => {
      // Directory imports route through the packager internally, so they end
      // up with the same signed checksums + signature as a real .netapp.
      (await cli.run(`module remove ${moduleId}`)).expectSuccess();
      (await cli.run(`module import ${modulePath}`)).expectSuccess();

      const auditResult = await cli.run(`module audit ${moduleId}`);
      auditResult.expectSuccess();
      const auditCombined = `${auditResult.stdout}\n${auditResult.stderr}`;
      expect(auditCombined).toContain('passed integrity check');
      expect(auditCombined).toContain('No violations found');

      const db = new Database(ctx.dbPath);
      try {
        const integrity = db
          .prepare('SELECT checksums, signature FROM module_integrity WHERE module_id = ?')
          .get(moduleId) as { checksums: string; signature: string | null } | undefined;

        expect(integrity).toBeDefined();
        if (integrity) {
          const checksums = JSON.parse(integrity.checksums);
          expect(Object.keys(checksums).length).toBeGreaterThan(0);
          expect(integrity.signature).not.toBeNull();
          expect(integrity.signature?.length).toBeGreaterThan(0);
        }
      } finally {
        db.close();
      }
    });
  });

  describe('build artifacts integrity', () => {
    const buildDir = join(modulePath, 'build');

    beforeEach(async () => {
      // Create build artifacts
      if (!existsSync(buildDir)) {
        mkdirSync(buildDir, { recursive: true });
      }
      execSync(`echo "binary content" > ${buildDir}/test-binary`, { stdio: 'pipe' });
      execSync(`echo '{"config": "test"}' > ${buildDir}/test-config.json`, { stdio: 'pipe' });

      // Build and import package
      (await cli.run(`package ${modulePath} --output ${packagePath}`)).expectSuccess();
      (await cli.run(`module import ${packagePath}`)).expectSuccess();
    });

    afterEach(() => {
      if (existsSync(`${buildDir}/test-binary`)) {
        execSync(`rm ${buildDir}/test-binary`, { stdio: 'pipe' });
      }
      if (existsSync(`${buildDir}/test-config.json`)) {
        execSync(`rm ${buildDir}/test-config.json`, { stdio: 'pipe' });
      }
    });

    test('artifacts are extracted on import', () => {
      const sourcePath = storedSourcePath();

      expect(existsSync(`${sourcePath}/build/test-binary`)).toBe(true);
      expect(existsSync(`${sourcePath}/build/test-config.json`)).toBe(true);
    });

    test('audit passes on clean artifacts', async () => {
      const result = await cli.run(`module audit ${moduleId}`);
      result.expectSuccess();

      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('passed integrity check');
      expect(combined).toContain('No violations found');
    });

    test('audit detects tampered artifacts', async () => {
      const sourcePath = storedSourcePath();

      execSync(`echo "TAMPERED" >> ${sourcePath}/build/test-binary`, { stdio: 'pipe' });

      const result = await cli.run(`module audit ${moduleId}`);
      expect(result.exitCode).not.toBe(0);

      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('failed integrity check');
      expect(combined).toContain('[MODIFIED]');
      expect(combined).toContain('build/test-binary');
    });

    test('audit detects missing artifacts', async () => {
      const sourcePath = storedSourcePath();

      execSync(`rm ${sourcePath}/build/test-binary`, { stdio: 'pipe' });

      const result = await cli.run(`module audit ${moduleId}`);
      expect(result.exitCode).not.toBe(0);

      const combined = `${result.stdout}\n${result.stderr}`;
      expect(combined).toContain('failed integrity check');
      expect(combined).toContain('[MISSING]');
      expect(combined).toContain('build/test-binary');
    });
  });
});
