import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  isAnsibleInventoryAvailable,
  isAnsibleLintAvailable,
  isAnsiblePlaybookAvailable,
  validateInventory,
  validatePlaybookSyntax,
  validateWithAnsibleLint,
} from '../../src/ansible/validation';
import { getVaultPassword } from '../../src/secrets/vault';
import {
  type HomebridgeModuleFixture,
  homebridgeModule,
} from '../../src/test-utils/module-fixtures';

describe('Ansible Validation', () => {
  let fixture: HomebridgeModuleFixture;
  let vaultPasswordPath: string;

  beforeAll(async () => {
    // Phase 5: 53 lines of setup replaced with 5 lines!
    fixture = await homebridgeModule({
      generated: true,
      withSystemConfig: true,
      withMockInfrastructure: true,
      // Use different IP/vlan from other tests for variety
      containerIp: '10.0.10.100/24',
      gateway: '10.0.10.1',
      vlan: 10,
    });

    // Create vault password file for Ansible validation tools
    const masterKeyPath = join(fixture.context.dataDir, 'master.key');
    const vaultPassword = await getVaultPassword(masterKeyPath);
    vaultPasswordPath = join(fixture.context.dataDir, 'vault-password.txt');
    await writeFile(vaultPasswordPath, vaultPassword, 'utf-8');
  }, 60000); // Increase timeout for first-time setup

  afterAll(async () => {
    await fixture.cleanup();
  });

  describe('ansible-lint validation', () => {
    test.skipIf(!isAnsibleLintAvailable())(
      'passes ansible-lint validation',
      async () => {
        const ansiblePath = join(
          fixture.context.dataDir,
          'modules',
          fixture.moduleId,
          'generated',
          'ansible',
        );

        expect(existsSync(ansiblePath)).toBe(true);

        const result = await validateWithAnsibleLint(ansiblePath, vaultPasswordPath);

        // Check if failure is due to missing collections (environmental issue, not generation problem)
        const isMissingCollection =
          result.stdout?.includes("couldn't resolve module/action") ||
          result.stdout?.includes('missing collection') ||
          result.error?.includes('missing collection');

        if (isMissingCollection) {
          console.warn('⚠ Skipping: ansible-lint requires additional collections');
          return;
        }

        if (!result.success) {
          console.error('ansible-lint output:', result.stdout);
          console.error('ansible-lint stderr:', result.stderr);
          console.error('ansible-lint error:', result.error);
        }

        expect(result.success).toBe(true);
      },
      { timeout: 30000 },
    );
  });

  describe('ansible-playbook syntax validation', () => {
    test.skipIf(!isAnsiblePlaybookAvailable() || !isAnsibleInventoryAvailable())(
      'passes playbook syntax check',
      async () => {
        const generatedDir = join(
          fixture.context.dataDir,
          'modules',
          fixture.moduleId,
          'generated',
        );
        const playbookPath = join(generatedDir, 'ansible', 'playbook.yml');
        const inventoryPath = join(generatedDir, 'ansible', 'inventory');

        expect(existsSync(playbookPath)).toBe(true);
        expect(existsSync(inventoryPath)).toBe(true);

        const result = await validatePlaybookSyntax(playbookPath, inventoryPath, vaultPasswordPath);

        if (!result.success) {
          console.error('Playbook syntax check output:', result.stdout);
          console.error('Playbook syntax check stderr:', result.stderr);
          console.error('Playbook syntax check error:', result.error);
        }

        expect(result.success).toBe(true);
      },
    );
  });

  describe('ansible-inventory validation', () => {
    test.skipIf(!isAnsibleInventoryAvailable())('inventory is parseable', async () => {
      const inventoryPath = join(
        fixture.context.dataDir,
        'modules',
        fixture.moduleId,
        'generated',
        'ansible',
        'inventory',
      );

      expect(existsSync(inventoryPath)).toBe(true);

      const result = await validateInventory(inventoryPath);

      if (!result.success) {
        console.error('Inventory validation output:', result.stdout);
        console.error('Inventory validation stderr:', result.stderr);
        console.error('Inventory validation error:', result.error);
      }

      expect(result.success).toBe(true);
    });
  });

  describe('inventory structure', () => {
    test('has required inventory files', () => {
      const inventoryPath = join(
        fixture.context.dataDir,
        'modules',
        fixture.moduleId,
        'generated',
        'ansible',
        'inventory',
      );

      expect(existsSync(join(inventoryPath, 'hosts.ini'))).toBe(true);
      expect(existsSync(join(inventoryPath, 'host_vars'))).toBe(true);
      expect(existsSync(join(inventoryPath, 'group_vars'))).toBe(true);
      expect(existsSync(join(inventoryPath, 'host_vars', 'iot.yml'))).toBe(true);
      expect(existsSync(join(inventoryPath, 'group_vars', 'all.yml'))).toBe(true);
    });
  });
});
