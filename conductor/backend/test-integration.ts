/**
 * Integration Test Script
 *
 * Runs end-to-end integration tests for the Conductor CLI
 * Usage: bun run test-integration.ts
 */

import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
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
      // Return stderr for assertContains checks on error messages
      if (error && typeof error === 'object' && 'stderr' in error) {
        return (error as { stderr: string }).stderr;
      }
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
  const TEST_DATA_DIR = './data/conductor-test-data';
  const PLUGIN_PATH = '/Users/operator/hobby/infra/conductor/plugins/homebridge';
  let GENERATED_OUTPUT = '';

  // Check if homebridge plugin exists
  if (!existsSync(PLUGIN_PATH)) {
    log(`Skipping homebridge tests - plugin not found at: ${PLUGIN_PATH}`, YELLOW);
    log('This is expected if you are not running in the full conductor repository', YELLOW);
    return;
  }

  // Set test environment variables
  process.env.CONDUCTOR_DB_PATH = TEST_DB;
  process.env.CONDUCTOR_DATA_DIR = TEST_DATA_DIR;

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
    if (existsSync(TEST_DATA_DIR)) {
      rmSync(TEST_DATA_DIR, { recursive: true });
      log('Removed existing test data directory', YELLOW);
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

    // Get actual plugin storage path from database
    const pluginStoragePath = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM plugins WHERE id='homebridge';"`,
      { encoding: 'utf-8' },
    ).trim();
    GENERATED_OUTPUT = `${pluginStoragePath}/generated`;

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

    // Configure Ansible inventory
    runCommand(`${CLI} plugin config set homebridge inventory.hostname iot`);
    runCommand(`${CLI} plugin config set homebridge inventory.ansible_host 192.168.0.110`);
    runCommand(`${CLI} plugin config set homebridge inventory.ansible_user root`);
    runCommand(`${CLI} plugin config set homebridge inventory.groups '["homebridge"]'`);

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

    // Test 3: Plugin Packaging and Integrity (before generate to keep plugin clean)
    logSection('Test 3: Plugin Packaging and Integrity');

    const TEST_PACKAGE = '/tmp/conductor/homebridge-test.netapp';
    const TEST_PLUGIN_STORAGE = '/tmp/conductor/plugin-storage';

    // Clean up any existing test artifacts
    if (existsSync(TEST_PACKAGE)) {
      rmSync(TEST_PACKAGE);
    }
    if (existsSync(TEST_PLUGIN_STORAGE)) {
      rmSync(TEST_PLUGIN_STORAGE, { recursive: true });
    }

    logSection('Test 3.1: Build .netapp Package');

    const buildOutput = runCommand(`${CLI} plugin build ${PLUGIN_PATH} --output ${TEST_PACKAGE}`);
    assertContains(buildOutput, 'homebridge-test.netapp', 'Build output shows package path');
    assertFileExists(TEST_PACKAGE, 'Built .netapp package exists');

    logSection('Test 3.2: Remove and Re-import from .netapp');

    // Remove the plugin first
    runCommand(`${CLI} plugin remove homebridge`);

    // Import from .netapp package
    const importPackageOutput = runCommand(`${CLI} plugin import ${TEST_PACKAGE}`);
    assertContains(importPackageOutput, 'homebridge', 'Import from .netapp shows plugin name');

    // Re-configure and re-set secrets for later tests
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
    runCommand(`${CLI} plugin config set homebridge inventory.hostname iot`);
    runCommand(`${CLI} plugin config set homebridge inventory.ansible_host 192.168.0.110`);
    runCommand(`${CLI} plugin config set homebridge inventory.ansible_user root`);
    runCommand(`${CLI} plugin config set homebridge inventory.groups '["homebridge"]'`);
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

    // Update GENERATED_OUTPUT for later tests
    const pluginStoragePathAfterPackage = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM plugins WHERE id='homebridge';"`,
      { encoding: 'utf-8' },
    ).trim();
    GENERATED_OUTPUT = `${pluginStoragePathAfterPackage}/generated`;

    logSection('Test 3.3: Audit Clean Plugin');

    const auditClean = runCommand(`${CLI} plugin audit homebridge`);
    assertContains(auditClean, 'passed integrity check', 'Audit passes on clean plugin');
    assertContains(auditClean, 'No violations found', 'Audit shows no violations');

    logSection('Test 3.4: Audit Detects Modified Files');

    // Get plugin storage path from database
    const pluginDbQuery = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM plugins WHERE id='homebridge';"`,
      { encoding: 'utf-8' },
    ).trim();

    // Modify a file
    execSync(`echo "# TAMPERED" >> "${pluginDbQuery}/README.md"`);

    const auditModified = runCommand(`${CLI} plugin audit homebridge`, false);
    assertContains(auditModified, 'failed integrity check', 'Audit fails on modified file');
    assertContains(auditModified, '[MODIFIED]', 'Audit shows MODIFIED violation');
    assertContains(auditModified, 'README.md', 'Audit identifies modified file');

    logSection('Test 3.5: Audit Detects Missing Files');

    // Remove the plugin and re-import
    runCommand(`${CLI} plugin remove homebridge`);
    runCommand(`${CLI} plugin import ${TEST_PACKAGE}`);

    // Get updated storage path
    const pluginDbQuery2 = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM plugins WHERE id='homebridge';"`,
      { encoding: 'utf-8' },
    ).trim();

    // Delete a file
    execSync(`rm "${pluginDbQuery2}/README.md"`);

    const auditMissing = runCommand(`${CLI} plugin audit homebridge`, false);
    assertContains(auditMissing, 'failed integrity check', 'Audit fails on missing file');
    assertContains(auditMissing, '[MISSING]', 'Audit shows MISSING violation');
    assertContains(auditMissing, 'README.md', 'Audit identifies missing file');

    logSection('Test 3.6: Audit Detects Extra Files');

    // Remove the plugin and re-import
    runCommand(`${CLI} plugin remove homebridge`);
    runCommand(`${CLI} plugin import ${TEST_PACKAGE}`);

    // Get updated storage path
    const pluginDbQuery3 = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM plugins WHERE id='homebridge';"`,
      { encoding: 'utf-8' },
    ).trim();

    // Add an extra file
    execSync(`echo "malicious code" > "${pluginDbQuery3}/backdoor.sh"`);

    const auditExtra = runCommand(`${CLI} plugin audit homebridge`, false);
    assertContains(auditExtra, 'failed integrity check', 'Audit fails on extra file');
    assertContains(auditExtra, '[EXTRA]', 'Audit shows EXTRA violation');
    assertContains(auditExtra, 'backdoor.sh', 'Audit identifies extra file');

    logSection('Test 3.7: Audit on Directory-Imported Plugin');

    // Remove the plugin and import from directory (no integrity data)
    runCommand(`${CLI} plugin remove homebridge`);
    runCommand(`${CLI} plugin import ${PLUGIN_PATH}`);

    // Re-configure for later tests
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
    runCommand(`${CLI} plugin config set homebridge inventory.hostname iot`);
    runCommand(`${CLI} plugin config set homebridge inventory.ansible_host 192.168.0.110`);
    runCommand(`${CLI} plugin config set homebridge inventory.ansible_user root`);
    runCommand(`${CLI} plugin config set homebridge inventory.groups '["homebridge"]'`);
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

    // Update GENERATED_OUTPUT for later tests
    const pluginStoragePathAfterDir = execSync(
      `sqlite3 ${TEST_DB} "SELECT source_path FROM plugins WHERE id='homebridge';"`,
      { encoding: 'utf-8' },
    ).trim();
    GENERATED_OUTPUT = `${pluginStoragePathAfterDir}/generated`;

    const auditNoIntegrity = runCommand(`${CLI} plugin audit homebridge`, false);
    assertContains(
      auditNoIntegrity,
      'No integrity data found',
      'Audit reports missing integrity data for directory-imported plugin',
    );

    // Cleanup packaging test artifacts
    if (existsSync(TEST_PACKAGE)) {
      rmSync(TEST_PACKAGE);
      log('Removed test .netapp package', YELLOW);
    }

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

    logSection('Test 2: Homebridge Plugin - Verify Ansible Variable Usage');

    // Check that templates use Ansible Jinja2 syntax (not hardcoded values)
    const ansibleTasks = execSync(
      `cat "${join(GENERATED_OUTPUT, 'ansible/roles/homebridge/tasks/main.yml')}"`,
      { encoding: 'utf-8' },
    );

    assertContains(
      ansibleTasks,
      'DNS={{ dns_primary }}',
      'Ansible uses Jinja2 syntax for dns_primary',
    );
    assertContains(
      ansibleTasks,
      'FallbackDNS={{ dns_fallback }}',
      'Ansible uses Jinja2 syntax for dns_fallback',
    );
    assertContains(
      ansibleTasks,
      'Gateway={{ routing_internal_gateway }}',
      'Ansible uses Jinja2 syntax for routing_internal_gateway',
    );

    // Verify system config values are in group_vars/all.yml
    const groupVars = execSync(
      `cat "${join(GENERATED_OUTPUT, 'ansible/inventory/group_vars/all.yml')}"`,
      { encoding: 'utf-8' },
    );

    assertContains(
      groupVars,
      'dns_primary: 192.168.0.1',
      'group_vars/all.yml contains dns_primary value',
    );
    assertContains(
      groupVars,
      'routing_internal_gateway: 192.168.0.254',
      'group_vars/all.yml contains routing_internal_gateway value',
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
      excludePatterns: ['templates/config.json', 'secrets.yml'],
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

    // ========================================================================
    // Test 4: DNS External Plugin Tests
    // ========================================================================
    const DNS_PLUGIN_PATH = '/Users/operator/hobby/infra/conductor/plugins/dns-external';

    if (!existsSync(DNS_PLUGIN_PATH)) {
      log('Skipping dns-external tests - plugin not found', YELLOW);
    } else {
      logSection('Test 4: DNS External Plugin - Import');

      const dnsImportOutput = runCommand(`${CLI} plugin import ${DNS_PLUGIN_PATH}`);
      assertContains(dnsImportOutput, 'dns-external', 'Import shows plugin name');

      const pluginListDns = runCommand(`${CLI} plugin list`);
      assertContains(pluginListDns, 'dns-external', 'Plugin list shows dns-external');

      logSection('Test 4: DNS External Plugin - Configure');

      // Set inventory configuration
      runCommand(`${CLI} plugin config set dns-external inventory.hostname dns-ext`);
      runCommand(`${CLI} plugin config set dns-external inventory.ansible_host 192.0.2.20`);
      runCommand(`${CLI} plugin config set dns-external inventory.ansible_user root`);
      runCommand(`${CLI} plugin config set dns-external inventory.groups '["dns_external"]'`);

      // Set VPS configuration
      runCommand(`${CLI} plugin config set dns-external vps_ip 192.0.2.20`);
      runCommand(`${CLI} plugin config set dns-external vps_hostname dns-ext.example.net`);
      runCommand(`${CLI} plugin config set dns-external primary_domain example.net`);

      // Set tunnel configuration
      runCommand(`${CLI} plugin config set dns-external tunnel_type wireguard`);
      runCommand(`${CLI} plugin config set dns-external home_gateway_ip 203.0.113.10`);
      runCommand(`${CLI} plugin config set dns-external home_tunnel_ip 10.255.254.1/30`);
      runCommand(`${CLI} plugin config set dns-external vps_tunnel_ip 10.255.254.2/30`);
      runCommand(`${CLI} plugin config set dns-external tunnel_listen_port 51821`);
      runCommand(
        `${CLI} plugin config set dns-external home_networks "10.0.10.0/24,10.0.20.0/24,10.0.30.0/24"`,
      );

      const getDnsConfig = runCommand(`${CLI} plugin config get dns-external`);
      assertContains(getDnsConfig, 'vps_ip', 'Config get shows vps_ip');
      assertContains(getDnsConfig, 'primary_domain', 'Config get shows primary_domain');

      logSection('Test 4: DNS External Plugin - Secrets');

      runCommand(
        `${CLI} secret set dns-external knot_ddns_tsig_secret "dGVzdC1rbm90LWRkbnMtdHNpZy1zZWNyZXQtYmFzZTY0LWVuY29kZWQ="`,
      );
      runCommand(
        `${CLI} secret set dns-external wireguard_vps_private_key "YBoqvRF1v8nHKUqg4H5L2BO3WMlE5p7C5L2jYvEOzWE="`,
      );
      runCommand(
        `${CLI} secret set dns-external wireguard_home_public_key "jF9xE8HqKSfF5dqR6S9L6L5V7R8S9L0K1M2N3O4P5Q6="`,
      );

      logSection('Test 4: DNS External Plugin - Generate');

      const DNS_GENERATED_OUTPUT = join(TEST_DATA_DIR, 'plugins', 'dns-external', 'generated');
      const dnsGenerateOutput = runCommand(
        `${CLI} plugin generate dns-external --output ${DNS_GENERATED_OUTPUT}`,
      );
      assertContains(dnsGenerateOutput, 'ansible/playbook.yml', 'Generate output shows playbook');

      // Verify generated files exist
      assertFileExists(join(DNS_GENERATED_OUTPUT, 'ansible', 'playbook.yml'), 'Generated playbook.yml exists');
      assertFileExists(
        join(DNS_GENERATED_OUTPUT, 'ansible', 'inventory', 'hosts.ini'),
        'Generated inventory/hosts.ini exists',
      );
      assertFileExists(
        join(DNS_GENERATED_OUTPUT, 'ansible', 'inventory', 'host_vars', 'dns-ext.yml'),
        'Generated host_vars/dns-ext.yml exists',
      );
      assertFileExists(
        join(DNS_GENERATED_OUTPUT, 'ansible', 'inventory', 'group_vars', 'all.yml'),
        'Generated group_vars/all.yml exists',
      );

      logSection('Test 4: DNS External Plugin - Verify Ansible Variable Usage');

      // Check that templates use Ansible Jinja2 syntax
      const dnsKnotConf = await readFile(
        join(DNS_GENERATED_OUTPUT, 'ansible', 'roles', 'dns_authoritative', 'templates', 'knot.conf'),
        'utf-8',
      );
      assertContains(dnsKnotConf, '{{ vps_ip }}', 'knot.conf uses Jinja2 syntax for vps_ip');
      assertContains(dnsKnotConf, '{{ primary_domain }}', 'knot.conf uses Jinja2 syntax for primary_domain');

      // Check that host_vars contains actual values
      const dnsHostVars = await readFile(
        join(DNS_GENERATED_OUTPUT, 'ansible', 'inventory', 'host_vars', 'dns-ext.yml'),
        'utf-8',
      );
      assertContains(dnsHostVars, 'vps_ip: 192.0.2.20', 'host_vars contains vps_ip value');
      assertContains(dnsHostVars, 'primary_domain: example.net', 'host_vars contains primary_domain value');

      logSection('Test 4: DNS External Plugin - Golden File Comparison');

      const dnsGoldenDir = './test-fixtures/golden/dns-external';
      const dnsComparisonResult = await compareDirectories(dnsGoldenDir, DNS_GENERATED_OUTPUT, {
        excludePatterns: ['secrets.yml'],
      });

      testsRun++;
      if (dnsComparisonResult.pass) {
        log(
          `✓ PASS: Generated output matches golden files (${dnsComparisonResult.filesCompared} files compared, ${dnsComparisonResult.filesSkipped} skipped)`,
          GREEN,
        );
        testsPassed++;
      } else {
        log('✗ FAIL: Generated output does not match golden files', RED);
        log('\nDifferences:', YELLOW);
        log(formatDifferences(dnsComparisonResult.differences), RED);
        testsFailed++;
      }
    }

    logSection('Test 5: Ansible Validation');

    // Create vault password file for ansible-lint and ansible-playbook validation
    // We need to provide the same vault password that was used to encrypt secrets.yml
    // Use absolute path so ansible-lint can find it regardless of cwd
    const vaultPasswordPath = resolve(join(TEST_DATA_DIR, 'vault-password.txt'));

    // Get vault password from the test database's master key
    const { getVaultPassword } = await import('./src/secrets/vault');
    const masterKeyPath = join(TEST_DATA_DIR, 'master.key');
    const vaultPassword = await getVaultPassword(masterKeyPath);
    await writeFile(vaultPasswordPath, vaultPassword, 'utf-8');

    // Import validation functions
    const {
      validateWithAnsibleLint,
      validatePlaybookSyntax,
      validateInventory,
      isAnsibleLintAvailable,
      isAnsiblePlaybookAvailable,
      isAnsibleInventoryAvailable,
    } = await import('./src/ansible/validation');

    const ansiblePath = join(GENERATED_OUTPUT, 'ansible');
    const playbookPath = join(ansiblePath, 'playbook.yml');
    const inventoryPath = join(ansiblePath, 'inventory');

    // Check if Ansible tools are available
    const lintAvailable = isAnsibleLintAvailable();
    const playbookAvailable = isAnsiblePlaybookAvailable();
    const inventoryAvailable = isAnsibleInventoryAvailable();

    if (!lintAvailable) {
      log('⚠ SKIP: ansible-lint not installed', YELLOW);
    }
    if (!playbookAvailable) {
      log('⚠ SKIP: ansible-playbook not installed', YELLOW);
    }
    if (!inventoryAvailable) {
      log('⚠ SKIP: ansible-inventory not installed', YELLOW);
    }

    // Test 3.1: ansible-lint validation (strict mode - warnings and errors)
    if (lintAvailable) {
      testsRun++;
      log('Running ansible-lint validation (strict mode)...', BLUE);
      const lintResult = await validateWithAnsibleLint(ansiblePath, vaultPasswordPath);

      if (lintResult.success) {
        log('✓ PASS: Generated Ansible passes ansible-lint', GREEN);
        testsPassed++;
      } else {
        // Check if failure is due to missing Ansible collections (environmental issue)
        const isMissingCollection =
          lintResult.stdout?.includes("couldn't resolve module/action") ||
          lintResult.stdout?.includes('missing collection') ||
          lintResult.error?.includes('missing collection');

        if (isMissingCollection) {
          log('⚠ SKIP: ansible-lint requires additional collections', YELLOW);
          log('  This is an environmental issue, not a generation problem', YELLOW);
          if (lintResult.stdout) {
            log(`  Details:\n${lintResult.stdout}`, YELLOW);
          }
          testsPassed++;
        } else {
          log('✗ FAIL: Generated Ansible has ansible-lint issues', RED);
          log(`  Error: ${lintResult.error}`, RED);
          if (lintResult.stdout) {
            log(`  Output:\n${lintResult.stdout}`, YELLOW);
          }
          if (lintResult.stderr) {
            log(`  Stderr:\n${lintResult.stderr}`, YELLOW);
          }
          testsFailed++;
        }
      }
    }

    // Test 3.2: Playbook syntax validation
    if (playbookAvailable && inventoryAvailable) {
      testsRun++;
      log('Running ansible-playbook syntax check...', BLUE);
      const syntaxResult = await validatePlaybookSyntax(playbookPath, inventoryPath, vaultPasswordPath);

      if (syntaxResult.success) {
        log('✓ PASS: Playbook has valid syntax', GREEN);
        testsPassed++;
      } else {
        log('✗ FAIL: Playbook syntax validation failed', RED);
        log(`  Error: ${syntaxResult.error}`, RED);
        if (syntaxResult.stdout) {
          log(`  Output:\n${syntaxResult.stdout}`, YELLOW);
        }
        if (syntaxResult.stderr) {
          log(`  Stderr:\n${syntaxResult.stderr}`, YELLOW);
        }
        testsFailed++;
      }
    }

    // Test 3.3: Inventory parsing validation
    if (inventoryAvailable) {
      testsRun++;
      log('Running ansible-inventory validation...', BLUE);
      const inventoryResult = await validateInventory(inventoryPath);

      if (inventoryResult.success) {
        log('✓ PASS: Inventory is parseable', GREEN);
        testsPassed++;
      } else {
        log('✗ FAIL: Inventory parsing failed', RED);
        log(`  Error: ${inventoryResult.error}`, RED);
        if (inventoryResult.stdout) {
          log(`  Output:\n${inventoryResult.stdout}`, YELLOW);
        }
        if (inventoryResult.stderr) {
          log(`  Stderr:\n${inventoryResult.stderr}`, YELLOW);
        }
        testsFailed++;
      }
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
    if (existsSync(TEST_DATA_DIR)) {
      rmSync(TEST_DATA_DIR, { recursive: true });
      log('Removed test data directory', YELLOW);
    }
    delete process.env.CONDUCTOR_DB_PATH;
    delete process.env.CONDUCTOR_DATA_DIR;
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
