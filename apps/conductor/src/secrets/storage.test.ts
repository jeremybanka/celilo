/**
 * Secret Storage Tests
 */

import Database from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { migrate } from 'drizzle-orm/bun-sqlite/migrator';
import type { DbClient } from '../db/client';
import * as schema from '../db/schema';
import { systemSecrets } from '../db/schema';
import { getSystemSecret, storeSystemSecret, systemSecretExists } from './storage';

describe('secret storage', () => {
  let testDir: string;
  let testDb: DbClient;

  beforeEach(() => {
    // Create temporary directory and database
    testDir = mkdtempSync(join(tmpdir(), 'conductor-test-'));
    const dbPath = join(testDir, 'test.db');
    const sqlite = new Database(dbPath);
    testDb = drizzle(sqlite, { schema });

    // Run migrations
    migrate(testDb, { migrationsFolder: './drizzle' });

    // Set master key environment variable
    process.env.CONDUCTOR_MASTER_KEY_PATH = join(testDir, 'master.key');
  });

  afterEach(() => {
    // Cleanup
    rmSync(testDir, { recursive: true, force: true });
    process.env.CONDUCTOR_MASTER_KEY_PATH = undefined;
  });

  test('stores and retrieves system secret', async () => {
    // Store a secret
    await storeSystemSecret('proxmox.root_password', 'test-password-123', testDb);

    // Verify it was stored
    expect(systemSecretExists('proxmox.root_password', testDb)).toBe(true);

    // Retrieve and verify
    const decrypted = await getSystemSecret('proxmox.root_password', testDb);
    expect(decrypted).toBe('test-password-123');
  });

  test('updates existing secret', async () => {
    // Store initial secret
    await storeSystemSecret('proxmox.root_password', 'old-password', testDb);

    // Update with new value
    await storeSystemSecret('proxmox.root_password', 'new-password', testDb);

    // Should have only one record
    const records = testDb.select().from(systemSecrets).all();
    expect(records).toHaveLength(1);

    // Should return new value
    const decrypted = await getSystemSecret('proxmox.root_password', testDb);
    expect(decrypted).toBe('new-password');
  });

  test('returns null for non-existent secret', async () => {
    const decrypted = await getSystemSecret('non.existent', testDb);
    expect(decrypted).toBeNull();
  });

  test('systemSecretExists returns false for non-existent', () => {
    expect(systemSecretExists('non.existent', testDb)).toBe(false);
  });

  test('encrypts secrets (ciphertext differs from plaintext)', async () => {
    const plaintext = 'my-secret-password';
    await storeSystemSecret('test.key', plaintext, testDb);

    // Read raw database record
    const record = testDb
      .select()
      .from(systemSecrets)
      .where(eq(systemSecrets.key, 'test.key'))
      .get();

    expect(record).toBeDefined();
    if (record) {
      // Encrypted value should not be plaintext
      expect(record.encryptedValue).not.toBe(plaintext);
      // Should have IV and auth tag
      expect(record.iv).toBeTruthy();
      expect(record.authTag).toBeTruthy();
    }
  });

  test('handles special characters in secrets', async () => {
    const specialChars = 'p@ssw0rd!@#$%^&*()_+-=[]{}|;:,.<>?/~`';
    await storeSystemSecret('test.special', specialChars, testDb);

    const decrypted = await getSystemSecret('test.special', testDb);
    expect(decrypted).toBe(specialChars);
  });

  test('handles long secrets', async () => {
    const longSecret = 'a'.repeat(1000);
    await storeSystemSecret('test.long', longSecret, testDb);

    const decrypted = await getSystemSecret('test.long', testDb);
    expect(decrypted).toBe(longSecret);
  });
});
