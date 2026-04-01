/**
 * Generate Golden Files
 *
 * Creates reference "golden" output files for regression testing.
 * Run this when you want to update the expected output.
 *
 * Usage: bun run generate-golden-files.ts
 */

import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import * as yaml from 'yaml';

const TEST_DB = './test-fixtures/golden-generation.db';
const GOLDEN_DIR = './test-fixtures/golden';
const TEST_VALUES_PATH = './test-fixtures/test-values.yml';
const MODULES_BASE_PATH = '../../modules';

interface InventoryConfig {
  hostname: string;
  ansible_host: string;
  ansible_user: string;
  groups: string[];
}

interface ModuleConfig {
  inventory?: InventoryConfig;
  secrets?: Record<string, string>;
  [key: string]: unknown;
}

interface TestValues {
  system: Record<string, unknown>;
  system_secrets?: Record<string, unknown>;
  modules: Record<string, ModuleConfig>;
}

async function loadTestValues(): Promise<TestValues> {
  const content = await readFile(TEST_VALUES_PATH, 'utf-8');
  return yaml.parse(content) as TestValues;
}

function execSync(command: string | string[]): string {
  const args = Array.isArray(command) ? command : ['/bin/sh', '-c', command];

  const proc = Bun.spawnSync(args, {
    env: {
      ...process.env,
      CONDUCTOR_DB_PATH: TEST_DB,
      CONDUCTOR_DATA_DIR: './test-fixtures/golden-data',
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });

  if (!proc.success) {
    const cmdStr = Array.isArray(command) ? command.join(' ') : command;
    throw new Error(`Command failed: ${cmdStr}\n${proc.stderr.toString()}`);
  }

  return proc.stdout.toString();
}

async function cleanState(): Promise<void> {
  console.log('🧹 Cleaning state...');

  // Remove test database
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  if (existsSync(`${TEST_DB}-wal`)) rmSync(`${TEST_DB}-wal`);
  if (existsSync(`${TEST_DB}-shm`)) rmSync(`${TEST_DB}-shm`);

  // Remove test data directory
  const testDataDir = './test-fixtures/golden-data';
  if (existsSync(testDataDir)) {
    rmSync(testDataDir, { recursive: true });
  }

  // Remove all generated output
  const tmpBase = '/tmp/conductor-golden';
  if (existsSync(tmpBase)) {
    rmSync(tmpBase, { recursive: true });
  }

  // Ensure data directory exists
  const dataDir = './data';
  if (!existsSync(dataDir)) {
    mkdirSync(dataDir, { recursive: true });
  }
}

async function setupDatabase(): Promise<void> {
  console.log('📊 Setting up database...');

  // Run migrations
  execSync('bun run src/db/migrate.ts');
}

async function setupSystemConfig(system: TestValues['system']): Promise<void> {
  console.log('🌐 Setting up system config...');

  // Recursively set all system config values
  function setConfigRecursive(obj: Record<string, unknown>, prefix = ''): void {
    for (const [key, value] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;

      if (value && typeof value === 'object' && !Array.isArray(value)) {
        // Recurse into nested objects
        setConfigRecursive(value as Record<string, unknown>, fullKey);
      } else {
        // Set leaf value - keep numbers as numbers, quote strings with spaces
        const valueStr =
          typeof value === 'string' && (value.includes(' ') || value.includes('$'))
            ? `"${value}"`
            : typeof value === 'number'
              ? String(value)
              : String(value);
        execSync(`bun run src/cli/index.ts system config set ${fullKey} ${valueStr}`);
      }
    }
  }

  setConfigRecursive(system);
}

async function setupSystemSecrets(systemSecrets: TestValues['system_secrets']): Promise<void> {
  if (!systemSecrets) return;

  console.log('🔐 Setting up system secrets...');

  // Recursively set all system secret values
  function setSecretRecursive(obj: Record<string, unknown>, prefix = ''): void {
    for (const [key, value] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${key}` : key;

      if (value && typeof value === 'object' && !Array.isArray(value)) {
        // Recurse into nested objects
        setSecretRecursive(value as Record<string, unknown>, fullKey);
      } else {
        // Set leaf value
        const valueStr =
          typeof value === 'string' && (value.includes(' ') || value.includes('$'))
            ? `"${value}"`
            : String(value);
        execSync(`bun run src/cli/index.ts system secret set ${fullKey} ${valueStr}`);
      }
    }
  }

  setSecretRecursive(systemSecrets);
}

async function configureModule(moduleId: string, config: ModuleConfig): Promise<void> {
  console.log(`⚙️  Configuring ${moduleId}...`);

  // Special case for test-module which lives in test-fixtures
  const modulePath =
    moduleId === 'test-module'
      ? './test-fixtures/paths-with-spaces/test module'
      : join(MODULES_BASE_PATH, moduleId);

  // Remove module if it exists (for idempotent runs)
  try {
    execSync(`bun run src/cli/index.ts module remove ${moduleId}`);
  } catch {
    // Module doesn't exist, that's fine
  }

  // Import module (quote path for spaces)
  execSync(`bun run src/cli/index.ts module import "${modulePath}"`);

  // Set module config
  const setConfig = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;

    const valueStr =
      typeof value === 'string' && value.includes(' ') ? `"${value}"` : String(value);
    execSync(`bun run src/cli/index.ts module config set ${moduleId} ${key} ${valueStr}`);
  };

  // Set all config values (except inventory and secrets which need special handling)
  for (const [key, value] of Object.entries(config)) {
    if (key === 'inventory' || key === 'secrets') continue;

    // Handle nested inventory configuration
    if (key.startsWith('inventory.')) {
      if (key === 'inventory.groups' && typeof value === 'string') {
        execSync(`bun run src/cli/index.ts module config set ${moduleId} ${key} '${value}'`);
      } else {
        setConfig(key, value);
      }
    } else {
      setConfig(key, value);
    }
  }

  // Set inventory configuration
  if (config.inventory) {
    setConfig('inventory.hostname', config.inventory.hostname);
    setConfig('inventory.ansible_host', config.inventory.ansible_host);
    setConfig('inventory.ansible_user', config.inventory.ansible_user);
    execSync(
      `bun run src/cli/index.ts module config set ${moduleId} inventory.groups '${JSON.stringify(config.inventory.groups)}'`,
    );
  }

  // Set secrets
  if (config.secrets) {
    for (const [key, value] of Object.entries(config.secrets)) {
      const valueStr = value.includes(' ') ? `"${value}"` : value;
      execSync(`bun run src/cli/index.ts secret set ${moduleId} ${key} ${valueStr}`);
    }
  }
}

async function populateCapabilitySecretsFromModuleSecrets(moduleId: string): Promise<void> {
  // For modules that PROVIDE capabilities with secrets, copy from module secrets to capability secrets
  // This is a workaround for Phase 0 - proper secret_ref mapping will be implemented later

  // Only needed for dns-external in Phase 0
  if (moduleId === 'dns-external') {
    try {
      const db = new Database(TEST_DB);

      // Get the capability ID
      const capability = db
        .prepare('SELECT id FROM capabilities WHERE module_id = ? AND capability_name = ?')
        .get(moduleId, 'dns_external') as { id: number } | undefined;

      if (!capability) {
        console.log('  ⚠️  Capability dns_external not found');
        db.close();
        return;
      }

      // Get module secret value and copy to capability secret
      const moduleSecret = db
        .prepare(
          'SELECT encrypted_value, iv, auth_tag FROM secrets WHERE module_id = ? AND name = ?',
        )
        .get(moduleId, 'knot_ddns_tsig_secret') as
        | { encrypted_value: Buffer; iv: Buffer; auth_tag: Buffer }
        | undefined;

      if (!moduleSecret) {
        console.log('  ⚠️  Module secret knot_ddns_tsig_secret not found');
        db.close();
        return;
      }

      db.prepare(
        `UPDATE capability_secrets
         SET encrypted_value = ?, iv = ?, auth_tag = ?, updated_at = unixepoch()
         WHERE capability_id = ? AND name = ?`,
      ).run(
        moduleSecret.encrypted_value,
        moduleSecret.iv,
        moduleSecret.auth_tag,
        capability.id,
        'tsig',
      );

      console.log('  🔐 Auto-populated capability secret from module secret');
      db.close();
    } catch (error) {
      // If this fails, generation will prompt for the secret
      console.log(`  ⚠️  Could not auto-populate capability secret: ${error}`);
    }
  }
}

async function generateTemplates(moduleId: string): Promise<string> {
  console.log(`🏗️  Generating templates for ${moduleId}...`);

  // Auto-populate capability secrets from module secrets if needed
  await populateCapabilitySecretsFromModuleSecrets(moduleId);

  const generatedOutput = `/tmp/conductor-golden/modules/${moduleId}/generated`;
  execSync(`bun run src/cli/index.ts module generate ${moduleId} --output ${generatedOutput}`);

  return generatedOutput;
}

async function validateTerraform(generatedOutput: string): Promise<void> {
  const terraformDir = join(generatedOutput, 'terraform');

  if (!existsSync(terraformDir)) {
    console.log('⏭️  No Terraform directory, skipping validation');
    return;
  }

  console.log('🔍 Validating generated Terraform...');

  try {
    // Run terraform init
    execSync(`cd "${terraformDir}" && terraform init -backend=false`);
    console.log('  ✓ terraform init passed');

    // Run terraform validate
    execSync(`cd "${terraformDir}" && terraform validate`);
    console.log('  ✓ terraform validate passed');
  } catch (error) {
    console.error('❌ Terraform validation failed!');
    throw error;
  }
}

async function copyToGolden(moduleId: string, generatedOutput: string): Promise<void> {
  console.log(`📋 Copying ${moduleId} to golden files...`);

  const goldenModuleDir = join(GOLDEN_DIR, moduleId);

  // Ensure golden directory exists
  if (existsSync(goldenModuleDir)) {
    rmSync(goldenModuleDir, { recursive: true });
  }
  mkdirSync(goldenModuleDir, { recursive: true });

  // Copy generated files to golden
  await copyDirectoryRecursive(generatedOutput, goldenModuleDir);

  console.log(`✅ Golden files saved to: ${goldenModuleDir}`);
}

async function copyDirectoryRecursive(src: string, dest: string): Promise<void> {
  if (!existsSync(dest)) {
    mkdirSync(dest, { recursive: true });
  }

  const entries = await readdir(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = join(src, entry.name);
    const destPath = join(dest, entry.name);

    // Skip files that shouldn't be in golden files:
    // - secrets.yml: encrypted content with random IVs
    // - .terraform/: terraform init artifacts (platform-specific binaries)
    // - .terraform.lock.hcl: terraform lock file (platform-specific hashes)
    if (
      entry.name === 'secrets.yml' ||
      entry.name === '.terraform' ||
      entry.name === '.terraform.lock.hcl'
    ) {
      continue;
    }

    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcPath, destPath);
    } else {
      copyFileSync(srcPath, destPath);
    }
  }
}

async function main(): Promise<void> {
  console.log('🌟 Generating Golden Files for Integration Tests\n');

  try {
    const testValues = await loadTestValues();

    await cleanState();
    await setupDatabase();
    await setupSystemConfig(testValues.system);
    await setupSystemSecrets(testValues.system_secrets);

    // Process each module
    const moduleIds = Object.keys(testValues.modules);
    console.log(`\n📦 Found ${moduleIds.length} module(s): ${moduleIds.join(', ')}\n`);

    for (const moduleId of moduleIds) {
      console.log(`\n${'='.repeat(60)}`);
      console.log(`Processing: ${moduleId}`);
      console.log('='.repeat(60));

      const config = testValues.modules[moduleId];
      await configureModule(moduleId, config);
      const generatedOutput = await generateTemplates(moduleId);
      await validateTerraform(generatedOutput);
      await copyToGolden(moduleId, generatedOutput);
    }

    console.log('\n✨ Golden files generated successfully for all modules!');
    console.log(`\n📁 Golden files location: ${GOLDEN_DIR}/`);
    for (const moduleId of moduleIds) {
      console.log(`   - ${moduleId}/`);
    }
  } catch (error) {
    console.error('❌ Error generating golden files:', error);
    process.exit(1);
  } finally {
    // Cleanup
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    if (existsSync(`${TEST_DB}-wal`)) rmSync(`${TEST_DB}-wal`);
    if (existsSync(`${TEST_DB}-shm`)) rmSync(`${TEST_DB}-shm`);
  }
}

await main();
