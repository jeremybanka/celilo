import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
  getFixturePath,
  getPluginTestConfig,
  getPluginTestSecrets,
  getSystemTestConfig,
  getSystemTestSecrets,
  loadTestValues,
} from './fixtures';

describe('Fixture Test Utilities', () => {
  describe('getFixturePath', () => {
    test('returns absolute path to fixture', () => {
      const path = getFixturePath('plugins/artifact-test');
      expect(path).toContain('test-fixtures/plugins/artifact-test');
      expect(path).toMatch(/^[/\\]/); // Starts with / or \ (absolute path)
    });

    test('handles nested paths', () => {
      const path = getFixturePath('plugins/artifact-test/manifest.yml');
      expect(path).toContain('test-fixtures/plugins/artifact-test/manifest.yml');
    });

    test('returns path that exists', () => {
      const path = getFixturePath('plugins/artifact-test');
      expect(existsSync(path)).toBe(true);
    });
  });

  describe('loadTestValues', () => {
    test('loads test-values.yml', async () => {
      const testValues = await loadTestValues();
      expect(testValues).toBeDefined();
      expect(testValues).toHaveProperty('system');
      expect(testValues).toHaveProperty('plugins');
    });

    test('contains expected system configuration', async () => {
      const testValues = await loadTestValues();
      expect(testValues.system).toBeDefined();
      expect(testValues.system?.dns).toBeDefined();
    });

    test('contains expected plugin data', async () => {
      const testValues = await loadTestValues();
      expect(testValues.plugins).toBeDefined();
      expect(testValues.plugins?.homebridge).toBeDefined();
    });
  });

  describe('getPluginTestConfig', () => {
    test('returns plugin configuration', async () => {
      const config = await getPluginTestConfig('homebridge');
      expect(config).toBeDefined();
      expect(config.vmid).toBe(2110);
      expect(config.hostname).toBe('iot');
    });

    test('excludes secrets from config', async () => {
      const config = await getPluginTestConfig('dns-external');
      expect(config).toBeDefined();
      expect(config.vps_ip).toBe('192.0.2.20');
      expect(config.secrets).toBeUndefined();
    });

    test('returns empty object for non-existent plugin', async () => {
      const config = await getPluginTestConfig('non-existent-plugin');
      expect(config).toEqual({});
    });

    test('handles plugin with no secrets', async () => {
      // Homebridge plugin has config but no secrets in test-values.yml
      const config = await getPluginTestConfig('homebridge');
      expect(config).toBeDefined();
      expect(config.hostname).toBeDefined();
    });
  });

  describe('getPluginTestSecrets', () => {
    test('returns plugin secrets', async () => {
      const secrets = await getPluginTestSecrets('dns-external');
      expect(secrets).toBeDefined();
      expect(secrets.knot_ddns_tsig_secret).toBeTruthy();
      expect(typeof secrets.knot_ddns_tsig_secret).toBe('string');
    });

    test('returns empty object for plugin with no secrets', async () => {
      const secrets = await getPluginTestSecrets('test-plugin');
      expect(secrets).toEqual({});
    });

    test('returns empty object for non-existent plugin', async () => {
      const secrets = await getPluginTestSecrets('non-existent-plugin');
      expect(secrets).toEqual({});
    });
  });

  describe('getSystemTestConfig', () => {
    test('returns system configuration', async () => {
      const config = await getSystemTestConfig();
      expect(config).toBeDefined();
      expect(config.primary_domain).toBe('example.com');
      expect(config.dns).toBeDefined();
    });

    test('contains nested configuration', async () => {
      const config = await getSystemTestConfig();
      expect(config.dns).toBeDefined();
      const dns = config.dns as Record<string, unknown>;
      expect(dns.primary).toBe('192.168.0.1');
    });
  });

  describe('getSystemTestSecrets', () => {
    test('returns system secrets', async () => {
      const secrets = await getSystemTestSecrets();
      expect(secrets).toBeDefined();
      expect(secrets.proxmox).toBeDefined();
    });

    test('contains nested secrets', async () => {
      const secrets = await getSystemTestSecrets();
      const proxmox = secrets.proxmox as Record<string, unknown>;
      expect(proxmox.root_password).toBe('test-root-password');
    });
  });
});
