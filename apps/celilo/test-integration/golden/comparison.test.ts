import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { compareDirectories, formatDifferences } from '../../src/test-utils/golden-diff';
import { skipIntegration } from '../../src/test-utils/integration-guard';
import { homebridgeModule } from '../../src/test-utils/module-fixtures';

type HomebridgeModuleFixture = Awaited<ReturnType<typeof homebridgeModule>>;

describe('Golden File Comparison', () => {
  let fixture: HomebridgeModuleFixture;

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

  describe('homebridge golden files', () => {
    test('generated output matches golden reference', async () => {
      const generatedDir = join(fixture.context.dataDir, 'modules', fixture.moduleId, 'generated');
      const goldenDir = join(process.cwd(), 'test-fixtures', 'golden', fixture.moduleId);

      // Check if --update-golden flag is present via env var or argv
      const updateGolden =
        process.env.UPDATE_GOLDEN === 'true' || process.argv.includes('--update-golden');

      if (updateGolden) {
        console.log(`Updating golden files at: ${goldenDir}`);
        // Ensure golden directory exists
        await mkdir(goldenDir, { recursive: true });
        // Copy generated files to golden directory
        await cp(generatedDir, goldenDir, { recursive: true });
        console.log('Golden files updated successfully!');
        return; // Skip comparison when updating
      }

      const comparison = await compareDirectories(goldenDir, generatedDir, {
        excludePatterns: ['ansible/secrets.yml'], // Encrypted file with random IV/auth tag
      });

      if (!comparison.pass) {
        const report = formatDifferences(comparison.differences);
        console.error('\nGolden file comparison failed:\n');
        console.error(report);
      }

      expect(comparison.pass).toBe(true);
    });

    // The `native` CI runner carries mise + build-essential and nothing else,
    // so `terraform` is absent there. Skipping by NAMED tool keeps the rest of
    // this file gating every PR (celilo#703) instead of the whole directory
    // being excluded by path for the sake of one test.
    test.skipIf(skipIntegration({ tools: ['terraform'] }))(
      'generated Terraform is valid',
      async () => {
        const generatedDir = join(
          fixture.context.dataDir,
          'modules',
          fixture.moduleId,
          'generated',
        );
        const terraformDir = join(generatedDir, 'terraform');

        if (!existsSync(terraformDir)) {
          // Module doesn't use Terraform, skip test
          return;
        }

        // Run terraform init
        const initProc = Bun.spawnSync(['terraform', 'init', '-backend=false'], {
          cwd: terraformDir,
          stdout: 'pipe',
          stderr: 'pipe',
        });

        if (!initProc.success) {
          console.error('terraform init failed:');
          console.error(initProc.stderr.toString());
        }
        expect(initProc.success).toBe(true);

        // Run terraform validate
        const validateProc = Bun.spawnSync(['terraform', 'validate'], {
          cwd: terraformDir,
          stdout: 'pipe',
          stderr: 'pipe',
        });

        if (!validateProc.success) {
          console.error('terraform validate failed:');
          console.error(validateProc.stderr.toString());
        }
        expect(validateProc.success).toBe(true);
      },
      30_000,
    );
  });
});
