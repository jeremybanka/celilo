import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  type HomebridgePluginFixture,
  homebridgePlugin,
} from '../../src/test-utils/plugin-fixtures';
import {
  type ExtractedValues,
  compareExtractedValues,
  extractAnsibleValues,
  extractTerraformValues,
  formatValueMismatches,
} from '../../src/test-utils/value-extractor';

describe('Value Extraction Testing', () => {
  let fixture: HomebridgePluginFixture;

  const expectedValues: ExtractedValues = {
    terraform: {
      vmid: 2110,
      hostname: 'iot',
      ip: '192.168.0.110/24',
      gateway: '192.168.0.254',
      vlan: 192,
      cores: 1,
      memory: 1024,
      storage: 'datacenter',
      rootfs_size: '20G',
    },
    ansible: {
      dns_primary: '192.168.0.1',
      dns_fallback: '8.8.8.8 1.1.1.1',
      // gateway removed - no longer a system-level config after container-services migration
    },
  };

  beforeAll(async () => {
    // Phase 5: 53 lines of setup replaced with 4 lines!
    fixture = await homebridgePlugin({
      generated: true,
      withSystemConfig: true,
      withMockInfrastructure: true,
    });
  }, 60000); // Increase timeout for first-time setup

  afterAll(async () => {
    await fixture.cleanup();
  });

  describe('terraform value extraction', () => {
    test('extracts correct values from main.tf', async () => {
      const terraformPath = join(
        fixture.context.dataDir,
        'plugins',
        fixture.pluginId,
        'generated',
        'terraform',
        'main.tf',
      );

      const extracted = await extractTerraformValues(terraformPath);

      expect(extracted.vmid).toBe(expectedValues.terraform.vmid);
      expect(extracted.hostname).toBe(expectedValues.terraform.hostname);
      expect(extracted.ip).toBe(expectedValues.terraform.ip);
      expect(extracted.gateway).toBe(expectedValues.terraform.gateway);
      expect(extracted.vlan).toBe(expectedValues.terraform.vlan);
      expect(extracted.cores).toBe(expectedValues.terraform.cores);
      expect(extracted.memory).toBe(expectedValues.terraform.memory);
      expect(extracted.storage).toBe(expectedValues.terraform.storage);
      expect(extracted.rootfs_size).toBe(expectedValues.terraform.rootfs_size);
    });
  });

  describe('ansible value extraction', () => {
    test('extracts correct values from group_vars/all.yml', async () => {
      const ansiblePath = join(
        fixture.context.dataDir,
        'plugins',
        fixture.pluginId,
        'generated',
        'ansible',
      );

      const extracted = await extractAnsibleValues(ansiblePath);

      expect(extracted.dns_primary).toBe(expectedValues.ansible.dns_primary);
      expect(extracted.dns_fallback).toBe(expectedValues.ansible.dns_fallback);
      // gateway no longer checked - removed from system config
    });
  });

  describe('comprehensive value comparison', () => {
    test('all values match expected configuration', async () => {
      const generatedDir = join(fixture.context.dataDir, 'plugins', fixture.pluginId, 'generated');

      const comparison = await compareExtractedValues(generatedDir, expectedValues);

      if (!comparison.pass) {
        const report = formatValueMismatches(comparison);
        console.error('\nValue extraction comparison failed:\n');
        console.error(report);
        throw new Error('Extracted values do not match expected values. See console for details.');
      }

      expect(comparison.pass).toBe(true);
    });
  });
});
