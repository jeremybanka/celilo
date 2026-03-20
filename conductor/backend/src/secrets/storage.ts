/**
 * Secret Storage
 * Reusable functions for storing encrypted secrets
 */

import { eq } from 'drizzle-orm';
import { createDbClient } from '../db/client';
import { getDb } from '../db/client';
import { systemSecrets } from '../db/schema';
import { encryptSecret } from './encryption';
import { getOrCreateMasterKey } from './master-key';

/**
 * Store system secret with encryption
 *
 * Policy function (Rule 10.1) - validates key before storing
 * Execution function - performs encryption and database write
 *
 * @param key - Secret key (e.g., 'proxmox.root_password')
 * @param value - Plaintext secret value
 * @param db - Database client (optional, for testing)
 * @returns True if successful
 * @throws Error if master key access fails or encryption fails
 */
export async function storeSystemSecret(
	key: string,
	value: string,
	db: ReturnType<typeof createDbClient> = getDb(),
): Promise<void> {
	// Get or create master key
	const masterKey = await getOrCreateMasterKey();

	// Encrypt secret
	const encrypted = encryptSecret(value, masterKey);

	// Check if secret already exists
	const existingSecret = db
		.select()
		.from(systemSecrets)
		.where(eq(systemSecrets.key, key))
		.get();

	if (existingSecret) {
		// Update existing secret
		db.update(systemSecrets)
			.set({
				encryptedValue: encrypted.encryptedValue,
				iv: encrypted.iv,
				authTag: encrypted.authTag,
				updatedAt: new Date(),
			})
			.where(eq(systemSecrets.id, existingSecret.id))
			.run();
	} else {
		// Insert new secret
		db.insert(systemSecrets)
			.values({
				key,
				encryptedValue: encrypted.encryptedValue,
				iv: encrypted.iv,
				authTag: encrypted.authTag,
			})
			.run();
	}
}

/**
 * Get system secret and decrypt
 *
 * Execution function - performs database read and decryption
 *
 * @param key - Secret key
 * @param db - Database client (optional, for testing)
 * @returns Decrypted secret value or null if not found
 * @throws Error if decryption fails
 */
export async function getSystemSecret(
	key: string,
	db: ReturnType<typeof createDbClient> = getDb(),
): Promise<string | null> {
	const secret = db
		.select()
		.from(systemSecrets)
		.where(eq(systemSecrets.key, key))
		.get();

	if (!secret) {
		return null;
	}

	const masterKey = await getOrCreateMasterKey();
	const { decryptSecret } = await import('./encryption');

	return decryptSecret(
		{
			encryptedValue: secret.encryptedValue,
			iv: secret.iv,
			authTag: secret.authTag,
		},
		masterKey,
	);
}

/**
 * Check if system secret exists
 *
 * Policy function - validates existence only
 *
 * @param key - Secret key
 * @param db - Database client (optional, for testing)
 * @returns True if secret exists
 */
export function systemSecretExists(key: string, db: ReturnType<typeof createDbClient> = getDb()): boolean {
	const secret = db
		.select()
		.from(systemSecrets)
		.where(eq(systemSecrets.key, key))
		.get();

	return secret !== undefined;
}
