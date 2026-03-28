/**
 * Tests for capability function loader
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import type { DbClient } from '../db/client';
import { cleanupTestDatabase, setupTestDatabase } from '../test-utils/database';
import { loadCapabilityFunctions } from './capability-loader';

// Minimal test module that exports a factory
const TEST_EMAIL_READER_MODULE = `
export function createEmailReader(creds) {
  return {
    searchEmails: async (query) => [{ id: '1', subject: 'test', query, hasCreds: !!creds.refreshToken }],
    waitForEmail: async (query) => ({ id: '1', subject: 'test' }),
    getEmailBody: async (id) => ({ text: 'body' }),
  };
}
`;

describe('Capability Loader', () => {
  let db: DbClient;
  let tempDir: string;

  beforeEach(async () => {
    db = await setupTestDatabase();
    tempDir = join(
      tmpdir(),
      `conductor-cap-test-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    mkdirSync(tempDir, { recursive: true });
  });

  afterEach(async () => {
    await cleanupTestDatabase(db);
  });

  test('returns empty object when no capabilities are registered', async () => {
    const result = await loadCapabilityFunctions('test-module', db);
    expect(result).toEqual({});
  });

  test('returns empty object when capability is registered but module does not exist', async () => {
    const modulePath = join(tempDir, 'gmail');
    mkdirSync(modulePath, { recursive: true });

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('gmail', 'Gmail', '1.0.0', '${modulePath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES ('gmail', 'email_reader', '1.0.0', '{}', unixepoch())`,
    );

    const result = await loadCapabilityFunctions('namecheap', db);
    expect(result).toEqual({});
  });

  test('loads email_reader capability when module, config, and secrets exist', async () => {
    // Create module directory with email-reader module
    const modulePath = join(tempDir, 'gmail');
    const scriptsDir = join(modulePath, 'scripts');
    mkdirSync(scriptsDir, { recursive: true });
    writeFileSync(join(scriptsDir, 'email-reader.ts'), TEST_EMAIL_READER_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('gmail', 'Gmail', '1.0.0', '${modulePath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES ('gmail', 'email_reader', '1.0.0', '{}', unixepoch())`,
    );
    db.$client.run(
      `INSERT INTO module_configs (module_id, key, value) VALUES ('gmail', 'client_id', 'test-client-id')`,
    );

    // Set encrypted secrets
    const { encryptSecret } = await import('../secrets/encryption');
    const { getOrCreateMasterKey } = await import('../secrets/master-key');
    const masterKey = await getOrCreateMasterKey();

    const clientSecretEnc = encryptSecret('test-client-secret', masterKey);
    db.$client.run(
      `INSERT INTO secrets (module_id, name, encrypted_value, iv, auth_tag) VALUES ('gmail', 'client_secret', '${clientSecretEnc.encryptedValue}', '${clientSecretEnc.iv}', '${clientSecretEnc.authTag}')`,
    );

    const refreshTokenEnc = encryptSecret('test-refresh-token', masterKey);
    db.$client.run(
      `INSERT INTO secrets (module_id, name, encrypted_value, iv, auth_tag) VALUES ('gmail', 'refresh_token', '${refreshTokenEnc.encryptedValue}', '${refreshTokenEnc.iv}', '${refreshTokenEnc.authTag}')`,
    );

    const result = await loadCapabilityFunctions('namecheap', db);

    expect(result).toHaveProperty('email_reader');
    expect(result.email_reader).toBeTruthy();

    // Verify the interface works
    const reader = result.email_reader as {
      searchEmails: (q: string) => Promise<Array<{ hasCreds: boolean }>>;
    };
    const emails = await reader.searchEmails('test query');
    expect(emails).toHaveLength(1);
    expect(emails[0].hasCreds).toBe(true);
  });

  test('skips email_reader when refresh_token is missing', async () => {
    const modulePath = join(tempDir, 'gmail');
    const scriptsDir = join(modulePath, 'scripts');
    mkdirSync(scriptsDir, { recursive: true });
    writeFileSync(join(scriptsDir, 'email-reader.ts'), TEST_EMAIL_READER_MODULE);

    db.$client.run(
      `INSERT INTO modules (id, name, version, source_path, manifest_data) VALUES ('gmail', 'Gmail', '1.0.0', '${modulePath}', '{}')`,
    );
    db.$client.run(
      `INSERT INTO capabilities (module_id, capability_name, version, data, registered_at) VALUES ('gmail', 'email_reader', '1.0.0', '{}', unixepoch())`,
    );
    db.$client.run(
      `INSERT INTO module_configs (module_id, key, value) VALUES ('gmail', 'client_id', 'test-client-id')`,
    );

    // Only client_secret, no refresh_token
    const { encryptSecret } = await import('../secrets/encryption');
    const { getOrCreateMasterKey } = await import('../secrets/master-key');
    const masterKey = await getOrCreateMasterKey();
    const clientSecretEnc = encryptSecret('test-client-secret', masterKey);
    db.$client.run(
      `INSERT INTO secrets (module_id, name, encrypted_value, iv, auth_tag) VALUES ('gmail', 'client_secret', '${clientSecretEnc.encryptedValue}', '${clientSecretEnc.iv}', '${clientSecretEnc.authTag}')`,
    );

    const result = await loadCapabilityFunctions('namecheap', db);
    expect(result.email_reader).toBeUndefined();
  });
});
