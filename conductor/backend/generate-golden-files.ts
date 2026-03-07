/**
 * Generate Golden Files
 *
 * Creates reference "golden" output files for regression testing.
 * Run this when you want to update the expected output.
 *
 * Usage: bun run generate-golden-files.ts
 */

import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as yaml from 'yaml';

const TEST_DB = './test-fixtures/golden-generation.db';
const GOLDEN_DIR = './test-fixtures/golden';
const TEST_VALUES_PATH = './test-fixtures/test-values.yml';
const PLUGINS_BASE_PATH = '/Users/operator/hobby/infra/conductor/plugins';

interface InventoryConfig {
  hostname: string;
  ansible_host: string;
  ansible_user: string;
  groups: string[];
}

interface PluginConfig {
  inventory?: InventoryConfig;
  secrets?: Record<string, string>;
  [key: string]: unknown;
}

interface TestValues {
  system: {
    dns: { primary: string; fallback: string };
    routing: { internal_gateway: string };
  };
  plugins: Record<string, PluginConfig>;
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

  execSync(`bun run src/cli/index.ts system config set dns.primary ${system.dns.primary}`);
  execSync(`bun run src/cli/index.ts system config set dns.fallback "${system.dns.fallback}"`);
  execSync(
    `bun run src/cli/index.ts system config set routing.internal_gateway ${system.routing.internal_gateway}`,
  );
}

async function configurePlugin(pluginId: string, config: PluginConfig): Promise<void> {
  console.log(`⚙️  Configuring ${pluginId}...`);

  const pluginPath = join(PLUGINS_BASE_PATH, pluginId);

  // Remove plugin if it exists (for idempotent runs)
  try {
    execSync(`bun run src/cli/index.ts plugin remove ${pluginId}`);
  } catch {
    // Plugin doesn't exist, that's fine
  }

  // Import plugin
  execSync(`bun run src/cli/index.ts plugin import ${pluginPath}`);

  // Set plugin config
  const setConfig = (key: string, value: unknown) => {
    if (value === undefined || value === null) return;

    const valueStr =
      typeof value === 'string' && value.includes(' ') ? `"${value}"` : String(value);
    execSync(`bun run src/cli/index.ts plugin config set ${pluginId} ${key} ${valueStr}`);
  };

  // Set all config values (except inventory and secrets which need special handling)
  for (const [key, value] of Object.entries(config)) {
    if (key === 'inventory' || key === 'secrets') continue;

    // Handle nested inventory configuration
    if (key.startsWith('inventory.')) {
      if (key === 'inventory.groups' && typeof value === 'string') {
        execSync(
          `bun run src/cli/index.ts plugin config set ${pluginId} ${key} '${value}'`,
        );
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
      `bun run src/cli/index.ts plugin config set ${pluginId} inventory.groups '${JSON.stringify(config.inventory.groups)}'`,
    );
  }

  // Set secrets
  if (config.secrets) {
    for (const [key, value] of Object.entries(config.secrets)) {
      const valueStr = value.includes(' ') ? `"${value}"` : value;
      execSync(`bun run src/cli/index.ts secret set ${pluginId} ${key} ${valueStr}`);
    }
  }
}

async function generateTemplates(pluginId: string): Promise<string> {
  console.log(`🏗️  Generating templates for ${pluginId}...`);

  const generatedOutput = `/tmp/conductor-golden/plugins/${pluginId}/generated`;
  execSync(`bun run src/cli/index.ts plugin generate ${pluginId} --output ${generatedOutput}`);

  return generatedOutput;
}

async function copyToGolden(pluginId: string, generatedOutput: string): Promise<void> {
  console.log(`📋 Copying ${pluginId} to golden files...`);

  const goldenPluginDir = join(GOLDEN_DIR, pluginId);

  // Ensure golden directory exists
  if (existsSync(goldenPluginDir)) {
    rmSync(goldenPluginDir, { recursive: true });
  }
  mkdirSync(goldenPluginDir, { recursive: true });

  // Copy generated files to golden
  await copyDirectoryRecursive(generatedOutput, goldenPluginDir);

  console.log(`✅ Golden files saved to: ${goldenPluginDir}`);
}

async function copyDirectoryRecursive(src: string, dest: string): Promise<void> {
  if (!existsSync(dest)) {
    mkdirSync(dest, { recursive: true });
  }

  const entries = await readdir(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = join(src, entry.name);
    const destPath = join(dest, entry.name);

    // Skip secrets.yml - these files contain encrypted content with random IVs
    // that changes on every generation, causing git noise without providing value
    // (we exclude them from comparison in tests anyway)
    if (entry.name === 'secrets.yml') {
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

    // Process each plugin
    const pluginIds = Object.keys(testValues.plugins);
    console.log(`\n📦 Found ${pluginIds.length} plugin(s): ${pluginIds.join(', ')}\n`);

    for (const pluginId of pluginIds) {
      console.log(`\n${'='.repeat(60)}`);
      console.log(`Processing: ${pluginId}`);
      console.log('='.repeat(60));

      const config = testValues.plugins[pluginId];
      await configurePlugin(pluginId, config);
      const generatedOutput = await generateTemplates(pluginId);
      await copyToGolden(pluginId, generatedOutput);
    }

    console.log('\n✨ Golden files generated successfully for all plugins!');
    console.log(`\n📁 Golden files location: ${GOLDEN_DIR}/`);
    for (const pluginId of pluginIds) {
      console.log(`   - ${pluginId}/`);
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
