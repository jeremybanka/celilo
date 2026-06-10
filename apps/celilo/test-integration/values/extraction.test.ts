import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { homebridgeModule } from '../../src/test-utils/module-fixtures';
import {
  type ExtractedValues,
  compareExtractedValues,
  extractAnsibleValues,
  extractTerraformValues,
  formatValueMismatches,
} from '../../src/test-utils/value-extractor';

type HomebridgeModuleFixture = Awaited<ReturnType<typeof homebridgeModule>>;

describe('Value Extraction Testing', () => {
  let fixture: HomebridgeModuleFixture;

  const expectedValues: ExtractedValues = {
    terraform: {
      hostname: 'iot',
      // vmid, container_ip: auto-allocated by IPAM
      // gateway, vlan: auto-derived from zone config
      // cores, memory, storage, disk: from manifest resources section
    },
    ansible: {
      dns_primary: '192.168.0.1',
      dns_fallback: '8.8.8.8 1.1.1.1',
      // gateway removed - no longer a system-level config after container-services migration
    },
  };

  beforeAll(async () => {
    // Phase 5: 53 lines of setup replaced with 4 lines!
    fixture = await homebridgeModule({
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
        'modules',
        fixture.moduleId,
        'generated',
        'terraform',
        'main.tf',
      );

      const extracted = await extractTerraformValues(terraformPath);

      // Only check user-configurable value
      expect(extracted.hostname).toBe(expectedValues.terraform.hostname);

      // Verify auto-allocated/derived values exist (but don't check specific values)
      expect(extracted.vmid).toBeDefined();
      expect(extracted.ip).toBeDefined();
      expect(extracted.gateway).toBeDefined();
      expect(extracted.vlan).toBeDefined();
      expect(extracted.cores).toBeDefined();
      expect(extracted.memory).toBeDefined();
      expect(extracted.storage).toBeDefined();
      expect(extracted.rootfs_size).toBeDefined();
    });
  });

  describe('ansible value extraction', () => {
    test('extracts correct values from group_vars/all.yml', async () => {
      const ansiblePath = join(
        fixture.context.dataDir,
        'modules',
        fixture.moduleId,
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
      const generatedDir = join(fixture.context.dataDir, 'modules', fixture.moduleId, 'generated');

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
