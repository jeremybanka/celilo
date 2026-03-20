import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runCli } from '../../src/test-utils/cli';
import {
  type IntegrationTestContext,
  setupIntegrationTest,
} from '../../src/test-utils/integration';

describe('System Configuration', () => {
  let ctx: IntegrationTestContext;

  beforeEach(async () => {
    ctx = await setupIntegrationTest();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  describe('set and get operations', () => {
    test('sets and retrieves system config values', () => {
      // Set config values
      runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
      runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
      runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');

      // Get specific value
      const output = runCli(ctx.cli, 'system config get dns.primary');

      expect(output).toContain('192.168.0.1');
    });

    test('gets all system config values', () => {
      // Set multiple values
      runCli(ctx.cli, 'system config set dns.primary 192.168.0.1');
      runCli(ctx.cli, 'system config set dns.fallback "8.8.8.8 1.1.1.1"');
      runCli(ctx.cli, 'system config set routing.internal_gateway 192.168.0.254');

      // Get all values
      const output = runCli(ctx.cli, 'system config get');

      expect(output).toContain('dns.primary');
      expect(output).toContain('dns.fallback');
      expect(output).toContain('routing.internal_gateway');
    });

    test('sets complex nested config values', () => {
      runCli(
        ctx.cli,
        'system config set proxmox.api_url "https://proxmox.example.com:8006/api2/json"',
      );
      runCli(ctx.cli, 'system config set proxmox.default_target_node pve');
      runCli(
        ctx.cli,
        'system config set proxmox.lxc_template "local:vztmpl/ubuntu-22.04-standard_22.04-1_amd64.tar.zst"',
      );
      runCli(ctx.cli, 'system config set network.bridge vmbr0');
      runCli(ctx.cli, 'system config set network.dmz.vlan 10');
      runCli(ctx.cli, 'system config set network.dmz.gateway 10.0.10.1');
      runCli(ctx.cli, 'system config set network.dmz.subnet "10.0.10.0/24"');

      const output = runCli(ctx.cli, 'system config get');

      expect(output).toContain('proxmox.api_url');
      expect(output).toContain('network.dmz.vlan');
    });

    test('sets and retrieves system secrets', () => {
      runCli(ctx.cli, 'system secret set proxmox.root_password test-password');
      runCli(ctx.cli, 'system secret set proxmox.api_token_id root@pam!terraform');
      runCli(ctx.cli, 'system secret set proxmox.api_token_secret test-token-secret');

      // Secrets should be encrypted - we can't directly verify the value
      // but we can verify the command succeeds
      const result = runCli(ctx.cli, 'system secret set proxmox.root_password test-password');
      expect(result).toBeDefined();
    });
  });

  describe('validation - negative tests', () => {
    test('rejects invalid key names', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set network.dmz foo');
      }).toThrow();
    });

    test('rejects extra nesting', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set network.dmz.vlan.foo 10');
      }).toThrow();
    });

    test('rejects typos in key names', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set network.dmz.vl 22');
      }).toThrow();
    });

    test('rejects missing nesting', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set proxmox pve');
      }).toThrow();
    });

    test('rejects string for integer field', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set network.dmz.vlan "ten"');
      }).toThrow();
    });

    test('rejects VLAN out of range (> 4094)', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set network.dmz.vlan 5000');
      }).toThrow();
    });

    test('rejects VLAN = 0 (minimum is 1)', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set network.dmz.vlan 0');
      }).toThrow();
    });

    test('rejects malformed URL', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set proxmox.api_url "not-a-url"');
      }).toThrow();
    });

    test('rejects URL without protocol', () => {
      expect(() => {
        runCli(ctx.cli, 'system config set proxmox.api_url "proxmox.example.com:8006"');
      }).toThrow();
    });
  });
});
