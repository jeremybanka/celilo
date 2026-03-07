/**
 * Integration Test Script
 *
 * Runs end-to-end integration tests for the Conductor CLI
 * Usage: bun run test-integration.ts
 */

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as yaml from 'yaml';
import { compareDirectories, formatDifferences } from './src/test-utils/golden-diff';
import {
  compareExtractedValues,
  formatValueMismatches,
  type ExtractedValues,
} from './src/test-utils/value-extractor';

// ANSI colors for output
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const BLUE = '\x1b[34m';
const RESET = '\x1b[0m';

let testsRun = 0;
let testsPassed = 0;
let testsFailed = 0;

function log(message: string, color = RESET): void {
  console.log(`${color}${message}${RESET}`);
}

function logSection(title: string): void {
  console.log();
  log(`${'='.repeat(60)}`, BLUE);
  log(title, BLUE);
  log(`${'='.repeat(60)}`, BLUE);
  console.log();
}

function runCommand(command: string, expectSuccess = true): string {
  testsRun++;
  try {
    const output = execSync(command, {
      cwd: process.cwd(),
      encoding: 'utf-8',
      stdio: 'pipe',
      env: process.env,
    });

    if (expectSuccess) {
      log(`✓ PASS: ${command}`, GREEN);
      testsPassed++;
    } else {
      log(`✗ FAIL: Command should have failed: ${command}`, RED);
      testsFailed++;
    }
    return output;
  } catch (error: unknown) {
    if (!expectSuccess) {
      log(`✓ PASS: Command failed as expected: ${command}`, GREEN);
      testsPassed++;
      return '';
    }

    log(`✗ FAIL: ${command}`, RED);
    if (error && typeof error === 'object' && 'stderr' in error) {
      log(`  Error: ${(error as { stderr: string }).stderr}`, RED);
    }
    testsFailed++;
    return '';
  }
}

function assertContains(output: string, expected: string, description: string): void {
  testsRun++;
  if (output.includes(expected)) {
    log(`✓ PASS: ${description}`, GREEN);
    testsPassed++;
  } else {
    log(`✗ FAIL: ${description}`, RED);
    log(`  Expected to find: "${expected}"`, RED);
    log(`  In output: ${output.substring(0, 200)}...`, RED);
    testsFailed++;
  }
}

function assertFileExists(path: string, description: string): void {
  testsRun++;
  if (existsSync(path)) {
    log(`✓ PASS: ${description}`, GREEN);
    testsPassed++;
  } else {
    log(`✗ FAIL: ${description}`, RED);
    log(`  File not found: ${path}`, RED);
    testsFailed++;
  }
}

async function runIntegrationTests(): Promise<void> {
  log('Conductor Phase 0 Integration Tests', BLUE);
  log('=====================================', BLUE);

  const CLI = 'bun run src/cli/index.ts';
  const TEST_DB = './data/conductor-test.db';
  const GENERATED_OUTPUT = '/tmp/conductor/plugins/homebridge/generated';
  const PLUGIN_PATH = '/Users/operator/hobby/infra/conductor/plugins/homebridge';

  // Check if homebridge plugin exists
  if (!existsSync(PLUGIN_PATH)) {
    log(`Skipping homebridge tests - plugin not found at: ${PLUGIN_PATH}`, YELLOW);
    log('This is expected if you are not running in the full conductor repository', YELLOW);
    return;
  }

  // Set test database environment variable
  process.env.CONDUCTOR_DB_PATH = TEST_DB;

  try {
    // Clean slate
    logSection('Setup: Clean State');

    // Ensure data directory exists
    const dataDir = './data';
    if (!existsSync(dataDir)) {
      mkdirSync(dataDir, { recursive: true });
      log('Created data directory', YELLOW);
    }

    if (existsSync(TEST_DB)) {
      rmSync(TEST_DB);
      log('Removed existing test database', YELLOW);
    }
    if (existsSync(`${TEST_DB}-wal`)) {
      rmSync(`${TEST_DB}-wal`);
    }
    if (existsSync(`${TEST_DB}-shm`)) {
      rmSync(`${TEST_DB}-shm`);
    }
    if (existsSync(GENERATED_OUTPUT)) {
      rmSync(GENERATED_OUTPUT, { recursive: true });
      log('Removed existing generated output', YELLOW);
    }

    // Run migrations to create schema
    log('Running database migrations...', YELLOW);
    runCommand('bun run src/db/migrate.ts');

    // Test 1: System Configuration
    logSection('Test 1: System Configuration');

    runCommand(`${CLI} system config set dns.primary 192.168.0.1`);
    runCommand(`${CLI} system config set dns.fallback "8.8.8.8 1.1.1.1"`);
    runCommand(`${CLI} system config set routing.internal_gateway 192.168.0.254`);

    const getOne = runCommand(`${CLI} system config get dns.primary`);
    assertContains(getOne, '192.168.0.1', 'Get specific system config value');

    const getAll = runCommand(`${CLI} system config get`);
    assertContains(getAll, 'dns.primary', 'Get all system config - contains dns.primary');
    assertContains(getAll, 'dns.fallback', 'Get all system config - contains dns.fallback');
    assertContains(
      getAll,
      'routing.internal_gateway',
      'Get all system config - contains routing.internal_gateway',
    );

    // Test 2: Plugin Workflow
    logSection('Test 2: Homebridge Plugin - Import');

    const importOutput = runCommand(`${CLI} plugin import ${PLUGIN_PATH}`);
    assertContains(importOutput, 'homebridge', 'Import shows plugin name');

    const listOutput = runCommand(`${CLI} plugin list`);
    assertContains(listOutput, 'homebridge', 'Plugin list shows homebridge');

    logSection('Test 2: Homebridge Plugin - Configure');

    // Configure plugin
    runCommand(`${CLI} plugin config set homebridge vmid 2110`);
    runCommand(`${CLI} plugin config set homebridge hostname iot`);
    runCommand(`${CLI} plugin config set homebridge container_ip "192.168.0.110/24"`);
    runCommand(`${CLI} plugin config set homebridge gateway 192.168.0.254`);
    runCommand(`${CLI} plugin config set homebridge vlan 192`);
    runCommand(`${CLI} plugin config set homebridge bridge_name "Home Bridge"`);
    runCommand(`${CLI} plugin config set homebridge bridge_username "0E:21:4A:BC:DE:F0"`);
    runCommand(`${CLI} plugin config set homebridge bridge_pin "031-45-154"`);
    runCommand(`${CLI} plugin config set homebridge cores 1`);
    runCommand(`${CLI} plugin config set homebridge memory 1024`);
    runCommand(`${CLI} plugin config set homebridge storage datacenter`);
    runCommand(`${CLI} plugin config set homebridge rootfs_size 20G`);
    runCommand(`${CLI} plugin config set homebridge bridge_port 51826`);

    const configOutput = runCommand(`${CLI} plugin config get homebridge`);
    assertContains(configOutput, 'vmid', 'Config get shows vmid');
    assertContains(configOutput, 'hostname', 'Config get shows hostname');

    logSection('Test 2: Homebridge Plugin - Secrets');

    // Set secrets
    runCommand(`${CLI} secret set homebridge vesync_username "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge vesync_password "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge leviton_email "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge leviton_password "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge lutron_bridge_id "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge lutron_ca_cert "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge lutron_client_cert "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge lutron_client_key "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge lutron_bridge_username "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge lutron_bridge_port "443"`);
    runCommand(`${CLI} secret set homebridge tplink_username "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge tplink_password "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge tuya_access_id "CONFIGURE_IN_UI"`);
    runCommand(`${CLI} secret set homebridge tuya_access_key "CONFIGURE_IN_UI"`);

    logSection('Test 2: Homebridge Plugin - Generate');

    const generateOutput = runCommand(`${CLI} plugin generate homebridge`);
    assertContains(generateOutput, 'terraform/main.tf', 'Generate output shows terraform/main.tf');
    assertContains(
      generateOutput,
      'ansible/playbook.yml',
      'Generate output shows ansible/playbook.yml',
    );

    // Verify generated files exist
    assertFileExists(
      join(GENERATED_OUTPUT, 'terraform/main.tf'),
      'Generated terraform/main.tf exists',
    );
    assertFileExists(
      join(GENERATED_OUTPUT, 'terraform/variables.tf'),
      'Generated terraform/variables.tf exists',
    );
    assertFileExists(
      join(GENERATED_OUTPUT, 'ansible/playbook.yml'),
      'Generated ansible/playbook.yml exists',
    );

    logSection('Test 2: Homebridge Plugin - Verify System Config Resolution');

    // Check that system config variables were resolved
    const ansibleTasks = execSync(
      `cat ${join(GENERATED_OUTPUT, 'ansible/roles/homebridge/tasks/main.yml')}`,
      { encoding: 'utf-8' },
    );

    assertContains(
      ansibleTasks,
      'DNS=192.168.0.1',
      'Ansible contains resolved dns.primary system config',
    );
    assertContains(
      ansibleTasks,
      'FallbackDNS=8.8.8.8 1.1.1.1',
      'Ansible contains resolved dns.fallback system config',
    );
    assertContains(
      ansibleTasks,
      'Gateway=192.168.0.254',
      'Ansible contains resolved routing.internal_gateway system config',
    );

    logSection('Test 2: Homebridge Plugin - Terraform Validation');

    // Validate Terraform syntax
    try {
      execSync('terraform fmt -check', {
        cwd: join(GENERATED_OUTPUT, 'terraform'),
        stdio: 'pipe',
      });
      log('✓ PASS: Generated Terraform files have valid HCL syntax', GREEN);
      testsPassed++;
      testsRun++;
    } catch {
      log('✗ FAIL: Generated Terraform files have invalid HCL syntax', RED);
      testsFailed++;
      testsRun++;
    }

    logSection('Test 2: Homebridge Plugin - Golden File Comparison');

    // Compare generated output against golden reference files
    // Exclude files with encrypted secrets (they change each run due to random salts)
    const goldenDir = './test-fixtures/golden/homebridge';
    const comparisonResult = await compareDirectories(goldenDir, GENERATED_OUTPUT, {
      excludePatterns: ['templates/config.json', 'inventory/secrets.yml'],
    });

    testsRun++;
    if (comparisonResult.pass) {
      const filesMsg = `${comparisonResult.filesCompared} files compared`;
      const skippedMsg =
        comparisonResult.filesSkipped > 0 ? `, ${comparisonResult.filesSkipped} skipped` : '';
      log(`✓ PASS: Generated output matches golden files (${filesMsg}${skippedMsg})`, GREEN);
      testsPassed++;
    } else {
      log(
        `✗ FAIL: Generated output differs from golden files (${comparisonResult.differences.length} differences)`,
        RED,
      );
      log('\nDifferences:', YELLOW);
      log(formatDifferences(comparisonResult.differences), RED);
      log('\nTo update golden files, run: bun run generate-golden-files.ts', YELLOW);
      testsFailed++;
    }

    logSection('Test 2: Homebridge Plugin - Value Extraction Testing');

    // Load expected values from test-values.yml
    const testValuesContent = await readFile('./test-fixtures/test-values.yml', 'utf-8');
    const testValues = yaml.parse(testValuesContent) as {
      system: { dns: { primary: string; fallback: string }; routing: { internal_gateway: string } };
      plugins: { homebridge: Record<string, unknown> };
    };

    const config = testValues.plugins.homebridge;
    const expectedValues: { terraform: ExtractedValues['terraform']; ansible: ExtractedValues['ansible'] } = {
      terraform: {
        vmid: config.vmid as number,
        hostname: config.hostname as string,
        ip: config.container_ip as string,
        gateway: config.gateway as string,
        vlan: config.vlan as number,
        cores: config.cores as number,
        memory: config.memory as number,
        storage: config.storage as string,
        rootfs_size: config.rootfs_size as string,
      },
      ansible: {
        dns_primary: testValues.system.dns.primary,
        dns_fallback: testValues.system.dns.fallback,
        gateway: testValues.system.routing.internal_gateway,
      },
    };

    // Extract and compare values
    const valueResult = await compareExtractedValues(GENERATED_OUTPUT, expectedValues);

    testsRun++;
    if (valueResult.pass) {
      const terraformCount = Object.keys(valueResult.extracted.terraform).length;
      const ansibleCount = Object.keys(valueResult.extracted.ansible).length;
      log(
        `✓ PASS: All extracted values match expected configuration (${terraformCount} terraform + ${ansibleCount} ansible values)`,
        GREEN,
      );
      testsPassed++;
    } else {
      log(
        `✗ FAIL: Extracted values do not match expected configuration (${valueResult.mismatches.length} mismatches)`,
        RED,
      );
      log('\nMismatches:', YELLOW);
      log(formatValueMismatches(valueResult), RED);
      testsFailed++;
    }
  } finally {
    // Cleanup
    logSection('Cleanup');
    if (existsSync(TEST_DB)) {
      rmSync(TEST_DB);
      log('Removed test database', YELLOW);
    }
    if (existsSync(`${TEST_DB}-wal`)) {
      rmSync(`${TEST_DB}-wal`);
    }
    if (existsSync(`${TEST_DB}-shm`)) {
      rmSync(`${TEST_DB}-shm`);
    }
    delete process.env.CONDUCTOR_DB_PATH;
  }

  // Summary
  logSection('Test Summary');
  log(`Total tests: ${testsRun}`, BLUE);
  log(`Passed: ${testsPassed}`, GREEN);
  log(`Failed: ${testsFailed}`, RED);

  if (testsFailed > 0) {
    log('\n❌ Integration tests FAILED', RED);
    process.exit(1);
  }

  log('\n✅ All integration tests PASSED', GREEN);
  process.exit(0);
}

// Run tests
await runIntegrationTests();
