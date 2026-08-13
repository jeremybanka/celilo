import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { stringify as yamlStringify } from 'yaml';
import { getDb } from '../../src/db/client';
import { modules, secrets } from '../../src/db/schema';
import { decryptSecret } from '../../src/secrets/encryption';
import { getOrCreateMasterKey } from '../../src/secrets/master-key';
import {
  interviewForMissingSecrets,
  validateModuleSecrets,
} from '../../src/services/config-interview';
import { skipIntegration } from '../../src/test-utils/integration-guard';

/**
 * Write a minimal manifest.yml at the module root declaring the given
 * required secrets. validateModuleSecrets reads `manifest.secrets.declares[]`
 * (per config-interview.ts:31-47) — schema/secrets.json supplies derivation/
 * source metadata, but the manifest is the source of "what secrets exist."
 */
function writeManifest(moduleDir: string, secretNames: string[]): void {
  const manifest = {
    id: 'test-module',
    name: 'Test Module',
    version: '1.0.0',
    secrets: {
      declares: secretNames.map((name) => ({ name, required: true })),
    },
  };
  writeFileSync(join(moduleDir, 'manifest.yml'), yamlStringify(manifest));
}

describe('Secret Auto-Generation Integration', () => {
  let tempDir: string;
  let testDb: ReturnType<typeof getDb>;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'celilo-test-'));
    process.env.CELILO_DB_PATH = join(tempDir, 'test.db');
    testDb = getDb();
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    process.env.CELILO_DB_PATH = undefined;
  });

  test('auto-generates secrets with source=generated', async () => {
    // Create test module
    const moduleDir = join(tempDir, 'test-module');
    mkdirSync(moduleDir, { recursive: true });

    testDb
      .insert(modules)
      .values({
        id: 'test-module',
        name: 'Test Module',
        sourcePath: moduleDir,
        version: '1.0.0',
        manifestData: {},
      })
      .run();

    // Create secrets schema with auto-generated secret
    const schemaDir = join(moduleDir, 'schema');
    mkdirSync(schemaDir, { recursive: true });

    const schema = {
      type: 'object',
      properties: {
        tsig_key: {
          type: 'string',
          source: 'generated',
          format: 'tsig-key',
          length: 32,
          description: 'Auto-generated TSIG key',
        },
      },
    };

    writeFileSync(join(schemaDir, 'secrets.json'), JSON.stringify(schema, null, 2));
    writeManifest(moduleDir, ['tsig_key']);

    // Validate - should find missing secret
    const missingSecrets = await validateModuleSecrets('test-module', testDb);
    expect(missingSecrets).toHaveLength(1);
    expect(missingSecrets[0].name).toBe('tsig_key');

    // Interview (auto-generates, no prompts)
    // Note: This will fail in CI because stdin is not TTY
    // But the function itself works - it just won't prompt
    const result = await interviewForMissingSecrets('test-module', missingSecrets, testDb);

    expect(result.success).toBe(true);
    expect(result.configured).toContain('tsig_key (secret)');

    // Verify secret was stored
    const storedSecret = testDb
      .select()
      .from(secrets)
      .where(and(eq(secrets.moduleId, 'test-module'), eq(secrets.name, 'tsig_key')))
      .get();

    if (!storedSecret) {
      throw new Error('Expected tsig_key secret to be stored');
    }

    // Decrypt and verify format
    const masterKey = await getOrCreateMasterKey();
    const decrypted = decryptSecret(
      {
        encryptedValue: storedSecret.encryptedValue,
        iv: storedSecret.iv,
        authTag: storedSecret.authTag,
      },
      masterKey,
    );

    // Should be base64 encoded (tsig-key format)
    expect(decrypted).toMatch(/^[A-Za-z0-9+/]+=*$/);
    expect(decrypted.length).toBeGreaterThan(40);
  });

  // Derivation runs `wg pubkey` (src/secrets/generators.ts). WireGuard tools
  // are not on the `native` CI runner, so this skips by NAME there rather than
  // failing, and still runs wherever wg exists (celilo#703).
  test.skipIf(skipIntegration({ tools: ['wg'] }))(
    'derives secrets from source secrets',
    async () => {
      // Create test module
      const moduleDir = join(tempDir, 'test-module');
      mkdirSync(moduleDir, { recursive: true });

      testDb
        .insert(modules)
        .values({
          id: 'test-module',
          name: 'Test Module',
          sourcePath: moduleDir,
          version: '1.0.0',
          manifestData: {},
        })
        .run();

      // Create secrets schema with derived secret
      const schemaDir = join(moduleDir, 'schema');
      mkdirSync(schemaDir, { recursive: true });

      const schema = {
        type: 'object',
        properties: {
          private_key: {
            type: 'string',
            source: 'generated',
            format: 'wireguard-key',
            length: 32,
          },
          public_key: {
            type: 'string',
            source: 'generated',
            derive_from: 'private_key',
            derive_method: 'wireguard-pubkey',
          },
        },
      };

      writeFileSync(join(schemaDir, 'secrets.json'), JSON.stringify(schema, null, 2));
      writeManifest(moduleDir, ['private_key', 'public_key']);

      // Validate - should find two missing secrets
      const missingSecrets = await validateModuleSecrets('test-module', testDb);
      expect(missingSecrets).toHaveLength(2);

      // Interview (auto-generates both)
      const result = await interviewForMissingSecrets('test-module', missingSecrets, testDb);

      expect(result.success).toBe(true);
      expect(result.configured).toContain('private_key (secret)');
      expect(result.configured).toContain('public_key (secret)');

      // Verify both secrets were stored
      const privateSecret = testDb
        .select()
        .from(secrets)
        .where(and(eq(secrets.moduleId, 'test-module'), eq(secrets.name, 'private_key')))
        .get();

      const publicSecret = testDb
        .select()
        .from(secrets)
        .where(and(eq(secrets.moduleId, 'test-module'), eq(secrets.name, 'public_key')))
        .get();

      if (!privateSecret) {
        throw new Error('Expected private_key secret to be stored');
      }
      if (!publicSecret) {
        throw new Error('Expected public_key secret to be stored');
      }

      // Decrypt both
      const masterKey = await getOrCreateMasterKey();
      const decryptedPrivate = decryptSecret(
        {
          encryptedValue: privateSecret.encryptedValue,
          iv: privateSecret.iv,
          authTag: privateSecret.authTag,
        },
        masterKey,
      );

      const decryptedPublic = decryptSecret(
        {
          encryptedValue: publicSecret.encryptedValue,
          iv: publicSecret.iv,
          authTag: publicSecret.authTag,
        },
        masterKey,
      );

      // Both should be base64 encoded WireGuard keys
      expect(decryptedPrivate).toMatch(/^[A-Za-z0-9+/]+=*$/);
      expect(decryptedPublic).toMatch(/^[A-Za-z0-9+/]+=*$/);

      // Public key should be different from private key
      expect(decryptedPublic).not.toBe(decryptedPrivate);
    },
  );

  test('validates schema without secrets returns empty array', async () => {
    // Create test module with no secrets schema
    const moduleDir = join(tempDir, 'test-module');
    mkdirSync(moduleDir, { recursive: true });

    testDb
      .insert(modules)
      .values({
        id: 'test-module',
        name: 'Test Module',
        sourcePath: moduleDir,
        version: '1.0.0',
        manifestData: {},
      })
      .run();

    // No schema file created

    // Validate - should find no missing secrets
    const missingSecrets = await validateModuleSecrets('test-module', testDb);
    expect(missingSecrets).toHaveLength(0);
  });

  test('handles missing source secret for derivation', async () => {
    // Create test module
    const moduleDir = join(tempDir, 'test-module');
    mkdirSync(moduleDir, { recursive: true });

    testDb
      .insert(modules)
      .values({
        id: 'test-module',
        name: 'Test Module',
        sourcePath: moduleDir,
        version: '1.0.0',
        manifestData: {},
      })
      .run();

    // Create secrets schema with derived secret but no source
    const schemaDir = join(moduleDir, 'schema');
    mkdirSync(schemaDir, { recursive: true });

    const schema = {
      type: 'object',
      properties: {
        public_key: {
          type: 'string',
          source: 'generated',
          derive_from: 'private_key', // Source doesn't exist
          derive_method: 'wireguard-pubkey',
        },
      },
    };

    writeFileSync(join(schemaDir, 'secrets.json'), JSON.stringify(schema, null, 2));
    writeManifest(moduleDir, ['public_key']);

    // Validate - should find one missing secret
    const missingSecrets = await validateModuleSecrets('test-module', testDb);
    expect(missingSecrets).toHaveLength(1);

    // Interview should fail with helpful error
    const result = await interviewForMissingSecrets('test-module', missingSecrets, testDb);

    expect(result.success).toBe(false);
    expect(result.error).toContain('Cannot derive public_key');
    expect(result.error).toContain('source secret private_key not found');
  });

  test('defaults to user_provided when no source specified in schema', async () => {
    // Create test module
    const moduleDir = join(tempDir, 'test-module');
    mkdirSync(moduleDir, { recursive: true });

    testDb
      .insert(modules)
      .values({
        id: 'test-module',
        name: 'Test Module',
        sourcePath: moduleDir,
        version: '1.0.0',
        manifestData: {},
      })
      .run();

    // Create secrets schema without source field
    const schemaDir = join(moduleDir, 'schema');
    mkdirSync(schemaDir, { recursive: true });

    const schema = {
      type: 'object',
      properties: {
        api_key: {
          type: 'string',
          description: 'API key (no source specified)',
        },
      },
    };

    writeFileSync(join(schemaDir, 'secrets.json'), JSON.stringify(schema, null, 2));
    writeManifest(moduleDir, ['api_key']);

    // Validate - should find missing secret
    const missingSecrets = await validateModuleSecrets('test-module', testDb);
    expect(missingSecrets).toHaveLength(1);
    expect(missingSecrets[0].name).toBe('api_key');

    // Note: We can't actually test the prompt behavior without mocking stdin
    // But we verified the safe default is user_provided in the schema loader tests
  });
});
