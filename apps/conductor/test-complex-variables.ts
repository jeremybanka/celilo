/**
 * Manual integration test for complex variables feature
 *
 * Tests the full workflow:
 * 1. Set a complex variable (array) using @file syntax
 * 2. Set a primitive variable
 * 3. Retrieve and verify both types
 *
 * Usage: bun run test-complex-variables.ts
 */

import { existsSync, rmSync } from 'node:fs';
import { closeDb, createDbClient } from './src/db/client';
import { runMigrations } from './src/db/migrate';
import { modules } from './src/db/schema';
import {
  formatConfigValue,
  getAllModuleConfigValues,
  getModuleConfigValue,
  setModuleConfigValue,
} from './src/services/module-config';

const TEST_DB = './test-complex-vars.db';

async function main() {
  console.log('🧪 Testing Complex Variables Feature\n');

  try {
    // Clean up old test database
    if (existsSync(TEST_DB)) {
      rmSync(TEST_DB);
    }
    if (existsSync(`${TEST_DB}-wal`)) {
      rmSync(`${TEST_DB}-wal`);
    }
    if (existsSync(`${TEST_DB}-shm`)) {
      rmSync(`${TEST_DB}-shm`);
    }

    // Set environment variable
    process.env.CONDUCTOR_DB_PATH = TEST_DB;

    // Initialize database
    console.log('📊 Initializing database...');
    await runMigrations(TEST_DB);

    // Insert test module
    const db = createDbClient({ path: TEST_DB });
    db.insert(modules)
      .values({
        id: 'dns-external',
        name: 'DNS External',
        version: '1.0.0',
        manifestData: {
          variables: {
            declares: [
              { name: 'zone', type: 'string' },
              { name: 'container_ip', type: 'string' },
              { name: 'zone_records', type: 'array' },
              { name: 'ttl_default', type: 'number' },
            ],
          },
        },
        sourcePath: '/test/path',
      })
      .run();

    console.log('✅ Database initialized\n');

    // Test 1: Set primitive values
    console.log('Test 1: Setting primitive values');
    await setModuleConfigValue('dns-external', 'zone', 'example.com');
    await setModuleConfigValue('dns-external', 'container_ip', '192.168.0.100');
    await setModuleConfigValue('dns-external', 'ttl_default', '300');
    console.log('✅ Primitive values set\n');

    // Test 2: Set complex value using @file
    console.log('Test 2: Setting complex value from file');
    await setModuleConfigValue('dns-external', 'zone_records', '@/tmp/test-zone-records.json');
    console.log('✅ Complex value set from file\n');

    // Test 3: Set complex value using JSON string
    console.log('Test 3: Setting complex value from JSON string');
    const jsonString = JSON.stringify([
      { name: 'api', type: 'A', value: '10.0.0.1' },
      { name: 'cdn', type: 'CNAME', value: 'cloudfront.example.com' },
    ]);
    await setModuleConfigValue('dns-external', 'zone_records', jsonString);
    console.log('✅ Complex value set from JSON string\n');

    // Test 4: Retrieve and verify all values
    console.log('Test 4: Retrieving all configuration values');
    const allConfigs = getAllModuleConfigValues('dns-external');

    console.log('\nConfiguration for dns-external:');
    console.log('='.repeat(60));
    for (const config of allConfigs) {
      const formatted = formatConfigValue(config);
      const type = config.isPrimitive ? 'primitive' : 'complex';
      console.log(`\n${config.key} [${type}]:`);
      console.log(formatted);
    }

    // Test 5: Retrieve specific values
    console.log('\n\nTest 5: Retrieving specific values');

    const zoneConfig = getModuleConfigValue('dns-external', 'zone');
    console.log(`\nzone (primitive): ${zoneConfig?.value}`);
    console.log(`  isPrimitive: ${zoneConfig?.isPrimitive}`);

    const recordsConfig = getModuleConfigValue('dns-external', 'zone_records');
    console.log(`\nzone_records (complex): ${JSON.stringify(recordsConfig?.value, null, 2)}`);
    console.log(`  isPrimitive: ${recordsConfig?.isPrimitive}`);

    // Verify types
    console.log('\n\nTest 6: Verifying data types');

    if (typeof zoneConfig?.value !== 'string') {
      throw new Error('❌ zone should be string');
    }
    console.log('✅ zone is string');

    if (!Array.isArray(recordsConfig?.value)) {
      throw new Error('❌ zone_records should be array');
    }
    console.log('✅ zone_records is array');

    if (recordsConfig.value.length !== 2) {
      throw new Error(`❌ zone_records should have 2 items, got ${recordsConfig.value.length}`);
    }
    console.log('✅ zone_records has 2 items');

    const firstRecord = recordsConfig.value[0] as Record<string, unknown>;
    if (
      firstRecord.name !== 'api' ||
      firstRecord.type !== 'A' ||
      firstRecord.value !== '10.0.0.1'
    ) {
      throw new Error('❌ First record does not match expected values');
    }
    console.log('✅ First record matches expected values');

    console.log('\n✨ All tests passed!');
  } catch (error) {
    console.error('\n❌ Test failed:', error);
    process.exit(1);
  } finally {
    closeDb();
    // Clean up
    if (existsSync(TEST_DB)) {
      rmSync(TEST_DB);
    }
    if (existsSync(`${TEST_DB}-wal`)) {
      rmSync(`${TEST_DB}-wal`);
    }
    if (existsSync(`${TEST_DB}-shm`)) {
      rmSync(`${TEST_DB}-shm`);
    }
  }
}

await main();
