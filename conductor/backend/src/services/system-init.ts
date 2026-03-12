/**
 * System Initialization Service
 *
 * Handles first-time system configuration with sensible defaults.
 * Supports both interactive and non-interactive (--accept-defaults) modes.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { loadSystemConfigSchema } from './system-config-schema-loader';
import { applyDerivations } from './system-config-derivation';
import { systemConfig } from '../db/schema';

/**
 * System configuration defaults
 *
 * These match the defaults in system_config.yml but are duplicated here
 * for programmatic access and to make --accept-defaults work without prompts.
 */
export interface SystemDefaults {
	// Network zones
	'network.dmz.subnet': string;
	'network.dmz.vlan': number;
	'network.dmz.bridge': string;
	'network.app.subnet': string;
	'network.app.vlan': number;
	'network.app.bridge': string;
	'network.secure.subnet': string;
	'network.secure.vlan': number;
	'network.secure.bridge': string;
	'network.internal.subnet': string;
	'network.internal.vlan': number;
	'network.internal.bridge': string;

	// Proxmox
	'proxmox.api_url': string;
	'proxmox.default_target_node': string;
	'proxmox.lxc_template': string;

	// VM defaults
	'vm.defaults.storage': string;

	// System settings
	primary_domain: string;
	'admin.email': string;

	// DNS
	'dns.primary': string;
	'dns.fallback': string;

	// Legacy keys (for backwards compatibility)
	'routing.internal_gateway': string;
	'management_server.ip': string;
}

/**
 * Get default configuration values from schema
 */
export async function getDefaultConfiguration(): Promise<SystemDefaults> {
	const schema = await loadSystemConfigSchema();

	const defaults: Partial<SystemDefaults> = {};

	for (const [key, property] of Object.entries(schema.properties)) {
		if (property.default !== undefined) {
			defaults[key as keyof SystemDefaults] = property.default as string | number;
		}
	}

	return defaults as SystemDefaults;
}

/**
 * Auto-detect SSH public key from common locations
 *
 * Checks ~/.ssh/ for common key files:
 * - id_ed25519.pub (preferred)
 * - id_rsa.pub
 * - id_ecdsa.pub
 *
 * @returns SSH public key content or null if none found
 */
export function autoDetectSSHKey(): string | null {
	const sshDir = join(homedir(), '.ssh');

	const keyFiles = ['id_ed25519.pub', 'id_rsa.pub', 'id_ecdsa.pub'];

	for (const keyFile of keyFiles) {
		const keyPath = join(sshDir, keyFile);
		if (existsSync(keyPath)) {
			try {
				const keyContent = readFileSync(keyPath, 'utf-8').trim();
				if (keyContent) {
					return keyContent;
				}
			} catch {
				// Ignore errors reading key file, try next one
				continue;
			}
		}
	}

	return null;
}

/**
 * Initialize system configuration with defaults
 *
 * @param db - Database instance
 * @param overrides - Optional overrides for specific keys (used for interactive mode)
 * @returns Configuration that was applied (for summary display)
 */
export async function initializeSystem(
	db: BunSQLiteDatabase,
	overrides: Partial<Record<string, string | number>> = {},
): Promise<{ config: Record<string, string | number>; derived: string[] }> {
	const defaults = await getDefaultConfiguration();

	// Auto-detect SSH key if not provided
	if (!overrides['ssh.public_key']) {
		const detectedKey = autoDetectSSHKey();
		if (detectedKey) {
			overrides['ssh.public_key'] = detectedKey;
		}
	}

	// Merge defaults with overrides
	const finalConfig = { ...defaults, ...overrides };

	// Track derived keys
	const derivedKeys: string[] = [];

	// Apply all configuration values
	// Base values trigger auto-derivation
	const schema = await loadSystemConfigSchema();

	for (const [key, value] of Object.entries(finalConfig)) {
		// Convert number to string for storage
		const valueStr = String(value);

		// Insert or update config
		db.insert(systemConfig)
			.values({ key, value: valueStr })
			.onConflictDoUpdate({
				target: systemConfig.key,
				set: { value: valueStr },
			})
			.run();

		// Apply derivations if this is a base value
		const property = schema.properties[key];
		if (property?.base_value && property.derives) {
			for (const derivedKey of property.derives) {
				await applyDerivations(key, valueStr, db);
				derivedKeys.push(derivedKey);
			}
		}
	}

	return {
		config: finalConfig,
		derived: derivedKeys,
	};
}

/**
 * Check if system is already initialized
 *
 * System is considered initialized if critical configuration exists:
 * - proxmox.api_url
 * - At least one network zone subnet
 * - ssh.public_key
 *
 * @param db - Database instance
 * @returns true if system appears to be initialized
 */
export function isSystemInitialized(db: BunSQLiteDatabase): boolean {
	const criticalKeys = [
		'proxmox.api_url',
		'network.dmz.subnet',
		'ssh.public_key',
	];

	let foundKeys = 0;

	for (const key of criticalKeys) {
		const result = db
			.select()
			.from(systemConfig)
			.where(eq(systemConfig.key, key))
			.get();

		if (result) {
			foundKeys++;
		}
	}

	// Consider initialized if at least 2 of 3 critical keys exist
	return foundKeys >= 2;
}
