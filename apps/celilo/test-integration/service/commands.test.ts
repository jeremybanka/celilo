/**
 * Integration tests for service commands
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { getDb } from '../../src/db/client';
import { containerServices } from '../../src/db/schema';
import { runCli, runCliExpectingFailure } from '../../src/test-utils/cli';
import type { IntegrationTestContext } from '../../src/test-utils/integration';
import { setupIntegrationTest } from '../../src/test-utils/integration';

describe('Service Commands', () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  describe('service list', () => {
    test('shows empty list when no services configured', () => {
      const output = runCli(ctx.cli, 'service list');

      expect(output).toContain('No container services configured');
      expect(output).toContain('celilo service add proxmox');
      expect(output).toContain('celilo service add digitalocean');
    });

    test('lists all configured services', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test services
        const db = getDb();
        await db.insert(containerServices).values([
          {
            id: 'test-proxmox-1',
            serviceId: 'test-proxmox',
            name: 'Test Proxmox',
            providerName: 'proxmox',
            zones: ['internal', 'dmz'],
            apiCredentialsEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            providerConfig: {
              default_target_node: 'pve',
              lxc_template: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
              storage: 'local-lvm',
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: 'test-digitalocean-1',
            serviceId: 'test-digital-ocean',
            name: 'Test Digital Ocean',
            providerName: 'digitalocean',
            zones: ['external'],
            apiCredentialsEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            providerConfig: {
              default_region: 'nyc3',
              default_size: 's-1vcpu-1gb',
              default_image: 'ubuntu-22-04-x64',
            },
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);

        const output = runCli(ctx.cli, 'service list');

        expect(output).toContain('Test Proxmox');
        expect(output).toContain('proxmox');
        expect(output).toContain('internal, dmz');
        expect(output).toContain('Test Digital Ocean');
        expect(output).toContain('digitalocean');
        expect(output).toContain('external');
        expect(output).toContain('Total: 2 services');
      } finally {
        // Restore original environment variable
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });

    test('filters services by zone', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test services
        const db = getDb();
        await db.insert(containerServices).values([
          {
            id: 'test-proxmox-dmz',
            serviceId: 'proxmox-dmz',
            name: 'Proxmox DMZ',
            providerName: 'proxmox',
            zones: ['dmz'],
            apiCredentialsEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            providerConfig: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: 'test-digitalocean-ext',
            serviceId: 'do-external',
            name: 'DO External',
            providerName: 'digitalocean',
            zones: ['external'],
            apiCredentialsEncrypted: JSON.stringify({
              encryptedValue: 'dummy',
              iv: 'dummy',
              authTag: 'dummy',
            }),
            providerConfig: {},
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);

        const output = runCli(ctx.cli, 'service list --zone dmz');

        expect(output).toContain('Proxmox DMZ');
        expect(output).not.toContain('DO External');
        expect(output).toContain('Total: 1 service');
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

  describe('service remove', () => {
    test('requires service ID argument', () => {
      expect(() => {
        runCli(ctx.cli, 'service remove');
      }).toThrow(/Service ID is required/);
    });

    test('fails when service does not exist', () => {
      expect(() => {
        runCli(ctx.cli, 'service remove nonexistent-service --force');
      }).toThrow(/Service not found/);
    });

    test('removes service successfully with --force flag', async () => {
      // Set environment variables to use test database
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        // Manually insert test service
        const db = getDb();
        await db.insert(containerServices).values({
          id: 'test-remove-service',
          serviceId: 'test-remove',
          name: 'Test Remove',
          providerName: 'proxmox',
          zones: ['internal'],
          apiCredentialsEncrypted: JSON.stringify({
            encryptedValue: 'dummy',
            iv: 'dummy',
            authTag: 'dummy',
          }),
          providerConfig: {},
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        runCli(ctx.cli, 'service remove test-remove --force');

        // The success BANNER now goes to stderr, not stdout: stdout carries the
        // result, stderr carries narration (celilo#699). `runCli` returns stdout
        // only, so asserting the banner here would be asserting the stream, not
        // the behaviour. The outcome check below is the real assertion and was
        // always the stronger one — it survives any future change to how the
        // confirmation is phrased or where it is printed.

        // Verify service was removed
        const listOutput = runCli(ctx.cli, 'service list');
        expect(listOutput).toContain('No container services configured');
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

  describe('service reconfigure', () => {
    test('requires service ID argument', () => {
      expect(() => {
        runCli(ctx.cli, 'service reconfigure');
      }).toThrow(/Usage: celilo service reconfigure/);
    });

    test('fails when service does not exist', () => {
      expect(() => {
        runCli(ctx.cli, 'service reconfigure nonexistent-service');
      }).toThrow(/Service 'nonexistent-service' not found/);
    });

    // Regression: service-reconfigure used to call getContainerServiceByName
    // (looking up by display name "Proxmox Home Lab") instead of
    // getContainerServiceByServiceId (looking up by kebab id "proxmox-home-lab"),
    // so passing the kebab id printed from `service list` always failed with
    // "Service '<id>' not found". Every other service command uses the kebab
    // id; reconfigure was the lone outlier. This test pins down the kebab-id
    // contract that matches the rest of the surface.
    test('looks up by kebab serviceId, not display name', async () => {
      const originalDbPath = process.env.CELILO_DB_PATH;
      process.env.CELILO_DB_PATH = ctx.dbPath;

      try {
        const db = getDb();
        await db.insert(containerServices).values({
          id: 'test-reconfigure-uuid',
          serviceId: 'test-reconfigure',
          name: 'Test Reconfigure Display Name',
          providerName: 'proxmox',
          zones: ['internal'],
          apiCredentialsEncrypted: JSON.stringify({
            encryptedValue: 'dummy',
            iv: 'dummy',
            authTag: 'dummy',
          }),
          providerConfig: {
            default_target_node: 'pve',
            lxc_template: 'local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst',
            storage: 'local-lvm',
          },
          createdAt: new Date(),
          updatedAt: new Date(),
        });

        // Reconfigure is interactive; with stdin closed it will exit at the
        // first prompt. We're not asserting completion — just that the lookup
        // step succeeds and we get past it. Pass the kebab serviceId, NOT the
        // display name.
        const output = runCliExpectingFailure(ctx.cli, 'service reconfigure test-reconfigure');

        // The bug we're guarding against: lookup failure on kebab serviceId.
        expect(output).not.toContain("Service 'test-reconfigure' not found");

        // Positive: we got past the lookup and into the reconfigure flow.
        expect(output).toContain('Reconfigure Service');
        expect(output).toContain('Test Reconfigure Display Name');
      } finally {
        if (originalDbPath) {
          process.env.CELILO_DB_PATH = originalDbPath;
        } else {
          process.env.CELILO_DB_PATH = undefined;
        }
      }
    });
  });

  describe('service help', () => {
    test('displays help for service command', () => {
      const output = runCli(ctx.cli, 'service --help');

      expect(output).toContain('Container Service Management');
      expect(output).toContain('add proxmox');
      expect(output).toContain('add digitalocean');
      expect(output).toContain('list');
      expect(output).toContain('remove');
    });

    test('requires subcommand', () => {
      expect(() => {
        runCli(ctx.cli, 'service');
      }).toThrow(/Service subcommand required/);
    });

    test('rejects unknown subcommand', () => {
      expect(() => {
        runCli(ctx.cli, 'service unknown');
      }).toThrow(/Unknown service subcommand/);
    });
  });

  describe('service add validation', () => {
    test('requires provider type for add command', () => {
      expect(() => {
        runCli(ctx.cli, 'service add');
      }).toThrow(/Provider type required/);
    });

    test('rejects unknown provider', () => {
      expect(() => {
        runCli(ctx.cli, 'service add unknown');
      }).toThrow(/Unknown provider/);
    });
  });
});
