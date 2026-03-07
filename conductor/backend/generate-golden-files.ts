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
const PLUGIN_PATH = '/Users/operator/hobby/infra/conductor/plugins/homebridge';
const GENERATED_OUTPUT = '/tmp/conductor-golden/plugins/homebridge/generated';

interface TestValues {
  system: {
    dns: { primary: string; fallback: string };
    routing: { internal_gateway: string };
  };
  plugins: {
    homebridge: {
      inventory?: {
        hostname: string;
        ansible_host: string;
        ansible_user: string;
        groups: string[];
      };
      vmid: number;
      hostname: string;
      container_ip: string;
      gateway: string;
      vlan: number;
      cores: number;
      memory: number;
      storage: string;
      rootfs_size: string;
      bridge_name: string;
      bridge_username: string;
      bridge_pin: string;
      bridge_port: number;
      secrets: Record<string, string>;
    };
  };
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

  // Remove generated output
  if (existsSync(GENERATED_OUTPUT)) {
    rmSync(GENERATED_OUTPUT, { recursive: true });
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

async function configurePlugin(values: TestValues): Promise<void> {
  console.log('⚙️  Configuring plugin...');

  const config = values.plugins.homebridge;
  const system = values.system;

  // Set system config
  execSync(`bun run src/cli/index.ts system config set dns.primary ${system.dns.primary}`);
  execSync(`bun run src/cli/index.ts system config set dns.fallback "${system.dns.fallback}"`);
  execSync(
    `bun run src/cli/index.ts system config set routing.internal_gateway ${system.routing.internal_gateway}`,
  );

  // Import plugin
  execSync(`bun run src/cli/index.ts plugin import ${PLUGIN_PATH}`);

  // Set plugin config
  // Note: Escape values properly - shell will handle quotes
  const setConfig = (key: string, value: string | number) => {
    const valueStr = typeof value === 'string' && value.includes(' ') ? `"${value}"` : String(value);
    execSync(`bun run src/cli/index.ts plugin config set homebridge ${key} ${valueStr}`);
  };

  setConfig('vmid', config.vmid);
  setConfig('hostname', config.hostname);
  setConfig('container_ip', config.container_ip);
  setConfig('gateway', config.gateway);
  setConfig('vlan', config.vlan);
  setConfig('cores', config.cores);
  setConfig('memory', config.memory);
  setConfig('storage', config.storage);
  setConfig('rootfs_size', config.rootfs_size);
  setConfig('bridge_name', config.bridge_name);
  setConfig('bridge_username', config.bridge_username);
  setConfig('bridge_pin', config.bridge_pin);
  setConfig('bridge_port', config.bridge_port);

  // Set inventory configuration
  if (config.inventory) {
    setConfig('inventory.hostname', config.inventory.hostname);
    setConfig('inventory.ansible_host', config.inventory.ansible_host);
    setConfig('inventory.ansible_user', config.inventory.ansible_user);
    execSync(
      `bun run src/cli/index.ts plugin config set homebridge inventory.groups '${JSON.stringify(config.inventory.groups)}'`,
    );
  }

  // Set secrets
  for (const [key, value] of Object.entries(config.secrets)) {
    const valueStr = value.includes(' ') ? `"${value}"` : value;
    execSync(`bun run src/cli/index.ts secret set homebridge ${key} ${valueStr}`);
  }
}

async function generateTemplates(): Promise<void> {
  console.log('🏗️  Generating templates...');

  execSync(`bun run src/cli/index.ts plugin generate homebridge --output ${GENERATED_OUTPUT}`);
}

async function copyToGolden(): Promise<void> {
  console.log('📋 Copying to golden files...');

  const goldenHomebridge = join(GOLDEN_DIR, 'homebridge');

  // Ensure golden directory exists
  if (existsSync(goldenHomebridge)) {
    rmSync(goldenHomebridge, { recursive: true });
  }
  mkdirSync(goldenHomebridge, { recursive: true });

  // Copy generated files to golden
  await copyDirectoryRecursive(GENERATED_OUTPUT, goldenHomebridge);

  console.log(`✅ Golden files saved to: ${goldenHomebridge}`);
}

async function copyDirectoryRecursive(src: string, dest: string): Promise<void> {
  if (!existsSync(dest)) {
    mkdirSync(dest, { recursive: true });
  }

  const entries = await readdir(src, { withFileTypes: true });

  for (const entry of entries) {
    const srcPath = join(src, entry.name);
    const destPath = join(dest, entry.name);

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
    await configurePlugin(testValues);
    await generateTemplates();
    await copyToGolden();

    console.log('\n✨ Golden files generated successfully!');
    console.log('\nGenerated files:');
    console.log('  - terraform/main.tf');
    console.log('  - terraform/variables.tf');
    console.log('  - terraform/outputs.tf');
    console.log('  - ansible/playbook.yml');
    console.log('  - ansible/roles/homebridge/tasks/main.yml');
    console.log('  - ansible/roles/homebridge/templates/config.json');
    console.log('  - ansible/roles/homebridge/handlers/main.yml');
    console.log('  - ansible/inventory/hosts.ini');
    console.log('  - ansible/inventory/host_vars/iot.yml');
    console.log('  - ansible/inventory/group_vars/all.yml');
    console.log('  - ansible/secrets.yml');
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
