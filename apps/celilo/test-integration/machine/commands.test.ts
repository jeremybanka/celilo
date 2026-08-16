/**
 * Integration tests for machine commands
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getDb } from '../../src/db/client';
import { machines, moduleInfrastructure, modules } from '../../src/db/schema';

/**
 * Put a module ONTO a machine the way a deploy does.
 *
 * These tests used to set `machines.assigned_module_ids` directly. That column
 * is gone (celilo#773) — occupancy is derived from `module_infrastructure` /
 * `module_systems` — and seeding the old snapshot is what let the tests pass
 * while the real fleet reported an occupied `briq` as "None (available)". A
 * test that seeds the thing under test rather than its cause proves nothing.
 */
function deployModuleOnMachine(moduleId: string, machineId: string): void {
  const db = getDb();
  db.insert(modules)
    .values({
      id: moduleId,
      name: moduleId,
      version: '1.0.0',
      manifestData: {},
      sourcePath: `/tmp/${moduleId}`,
    })
    .run();
  db.insert(moduleInfrastructure)
    .values({
      id: `infra-${moduleId}`,
      moduleId,
      infrastructureType: 'machine',
      machineId,
    })
    .run();
}
import { runCli } from '../../src/test-utils/cli';
import type { IntegrationTestContext } from '../../src/test-utils/integration';
import { setupIntegrationTest } from '../../src/test-utils/integration';

describe('Machine Commands', () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  describe('machine list', () => {
    test('shows empty list when no machines in pool', () => {
      const output = runCli(ctx.cli, 'machine list');

      expect(output).toContain('No machines in pool');
      expect(output).toContain('celilo machine add');
    });

    test('lists all machines in pool', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test machines
        const db = getDb();
        await db.insert(machines).values([
          {
            id: 'test-machine-1',
            hostname: 'pi-01',
            zone: 'internal',
            ipAddress: '192.168.0.50',
            sshUser: 'root',
            sshKeyEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            hardware: {
              cpu_cores: 4,
              memory_mb: 8192,
              disk_gb: 128,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: 'test-machine-2',
            hostname: 'vps-01',
            zone: 'external',
            ipAddress: '167.99.123.45',
            sshUser: 'ubuntu',
            sshKeyEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            hardware: {
              cpu_cores: 2,
              memory_mb: 2048,
              disk_gb: 50,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);

        deployModuleOnMachine('dns-external', 'test-machine-2');

        const output = runCli(ctx.cli, 'machine list');

        expect(output).toContain('pi-01 (internal)');
        expect(output).toContain('192.168.0.50');
        expect(output).toContain('4 cores');
        expect(output).toContain('8192 MB RAM');
        expect(output).toContain('128 GB disk');
        expect(output).toContain('None (available)');
        expect(output).toContain('vps-01 (external)');
        expect(output).toContain('167.99.123.45');
        expect(output).toContain('dns-external');
        expect(output).toContain('Total: 2 machines');
      } finally {
        // Restore original environment variable
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });

    test('filters machines by zone', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test machines
        const db = getDb();
        await db.insert(machines).values([
          {
            id: 'test-machine-internal',
            hostname: 'pi-internal',
            zone: 'internal',
            ipAddress: '192.168.0.50',
            sshUser: 'root',
            sshKeyEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            hardware: {
              cpu_cores: 4,
              memory_mb: 8192,
              disk_gb: 128,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: 'test-machine-external',
            hostname: 'vps-external',
            zone: 'external',
            ipAddress: '167.99.123.45',
            sshUser: 'ubuntu',
            sshKeyEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            hardware: {
              cpu_cores: 2,
              memory_mb: 2048,
              disk_gb: 50,
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);

        const output = runCli(ctx.cli, 'machine list --zone internal');

        expect(output).toContain('pi-internal');
        expect(output).not.toContain('vps-external');
        expect(output).toContain('Total: 1 machine');
      } finally {
        // Restore original environment variable
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });
  });

  describe('machine remove', () => {
    test('requires hostname or IP argument', () => {
      expect(() => {
        runCli(ctx.cli, 'machine remove');
      }).toThrow(/Hostname or IP address is required/);
    });

    test('fails when machine does not exist', () => {
      expect(() => {
        runCli(ctx.cli, 'machine remove nonexistent-machine --force');
      }).toThrow(/Machine not found/);
    });

    test('fails when machine has assigned modules', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test machine with assigned module
        const db = getDb();
        await db.insert(machines).values({
          id: 'test-machine-assigned',
          hostname: 'test-host',
          zone: 'internal',
          ipAddress: '192.168.0.50',
          sshUser: 'root',
          sshKeyEncrypted: JSON.stringify({
            encryptedValue: 'dummy',
            iv: 'dummy',
            authTag: 'dummy',
          }),
          hardware: {
            cpu_cores: 4,
            memory_mb: 8192,
            disk_gb: 128,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        deployModuleOnMachine('homebridge', 'test-machine-assigned');

        expect(() => {
          runCli(ctx.cli, 'machine remove test-host --force');
        }).toThrow(/Cannot remove machine with assigned modules/);
      } finally {
        // Restore original environment variable
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });

    test('removes machine successfully with --force flag', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test machine
        const db = getDb();
        await db.insert(machines).values({
          id: 'test-remove-machine',
          hostname: 'test-remove',
          zone: 'internal',
          ipAddress: '192.168.0.50',
          sshUser: 'root',
          sshKeyEncrypted: JSON.stringify({
            encryptedValue: 'dummy',
            iv: 'dummy',
            authTag: 'dummy',
          }),
          hardware: {
            cpu_cores: 4,
            memory_mb: 8192,
            disk_gb: 128,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        runCli(ctx.cli, 'machine remove test-remove --force');

        // The success BANNER now goes to stderr, not stdout: stdout carries the
        // result, stderr carries narration (celilo#699). `runCli` returns stdout
        // only, so asserting the banner here would be asserting the stream, not
        // the behaviour. The outcome check below is the real assertion and was
        // always the stronger one — it survives any future change to how the
        // confirmation is phrased or where it is printed.

        // Verify machine was removed
        const listOutput = runCli(ctx.cli, 'machine list');
        expect(listOutput).toContain('No machines in pool');
      } finally {
        // Restore original environment variable
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });
  });

  describe('machine status', () => {
    test('requires hostname argument', () => {
      expect(() => {
        runCli(ctx.cli, 'machine status');
      }).toThrow(/Hostname is required/);
    });

    test('fails when machine does not exist', () => {
      expect(() => {
        runCli(ctx.cli, 'machine status nonexistent-machine');
      }).toThrow(/Machine not found/);
    });

    test('displays machine status information', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test machine
        const db = getDb();
        await db.insert(machines).values({
          id: 'test-status-machine',
          hostname: 'test-status',
          zone: 'internal',
          ipAddress: '192.168.0.50',
          sshUser: 'root',
          sshKeyEncrypted: JSON.stringify({
            encryptedValue: 'dummy',
            iv: 'dummy',
            authTag: 'dummy',
          }),
          hardware: {
            cpu_cores: 4,
            memory_mb: 8192,
            disk_gb: 128,
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        const output = runCli(ctx.cli, 'machine status test-status');

        // Should display basic info even if SSH connection fails
        expect(output).toContain('test-status');
        expect(output).toContain('internal');
        expect(output).toContain('192.168.0.50');
        expect(output).toContain('4 cores');
        expect(output).toContain('8192 MB');
        expect(output).toContain('128 GB');
        expect(output).toContain('None (available)');
      } finally {
        // Restore original environment variable
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });
  });

  describe('machine help', () => {
    test('displays help for machine command', () => {
      const output = runCli(ctx.cli, 'machine --help');

      expect(output).toContain('Machine Pool Management');
      expect(output).toContain('machine add');
      expect(output).toContain('machine list');
      expect(output).toContain('machine status');
      expect(output).toContain('machine remove');
    });

    test('requires subcommand', () => {
      expect(() => {
        runCli(ctx.cli, 'machine');
      }).toThrow(/Machine subcommand required/);
    });

    test('rejects unknown subcommand', () => {
      expect(() => {
        runCli(ctx.cli, 'machine unknown');
      }).toThrow(/Unknown machine subcommand/);
    });
  });
});
