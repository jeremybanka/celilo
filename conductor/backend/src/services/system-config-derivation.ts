/**
 * System Config Derivation
 *
 * Derives system configuration values from base values
 */

import type { Database } from '../db/client';
import { systemConfig } from '../db/schema';
import { eq } from 'drizzle-orm';
import { loadSystemConfigSchema } from './system-config-schema-loader';
import type { SystemConfigProperty } from './system-config-schema-types';

/**
 * Derivation function type
 * Takes source value, returns derived value
 */
type DerivationFunction = (source: string) => string | number;

/**
 * Registry of available derivation functions
 */
const DERIVATION_FUNCTIONS: Record<string, DerivationFunction> = {
	/**
	 * Extract first usable IP from CIDR
	 * Example: first_usable_ip("10.0.10.0/24") → "10.0.10.1"
	 */
	first_usable_ip: (source: string): string => {
		const [network, _bits] = source.split('/');
		const octets = network.split('.').map(Number);

		// First usable IP is network address + 1
		// For /24: 10.0.10.0 → 10.0.10.1
		octets[3] += 1;

		return octets.join('.');
	},
};

/**
 * Resolve a derived value using schema definition
 */
export function resolveDerivedValue(
	key: string,
	property: SystemConfigProperty,
	currentConfig: Record<string, string>,
): string | number {
	const derivation = property.derived_from;

	if (!derivation) {
		throw new Error(`No derivation defined for ${key}`);
	}

	const { source, function: funcName } = derivation;

	// Get derivation function
	const func = DERIVATION_FUNCTIONS[funcName];
	if (!func) {
		throw new Error(`Unknown derivation function: ${funcName}`);
	}

	// Get source value
	const sourceValue = currentConfig[source];
	if (!sourceValue) {
		throw new Error(`Source value not found: ${source} (required by ${key})`);
	}

	// Apply derivation
	return func(sourceValue);
}

/**
 * Get all system config as a map
 */
async function getAllSystemConfig(db: Database): Promise<Record<string, string>> {
	const configs = await db.select().from(systemConfig).all();

	const configMap: Record<string, string> = {};
	for (const config of configs) {
		configMap[config.key] = config.value;
	}

	return configMap;
}

/**
 * Set system config value
 */
async function setSystemConfig(key: string, value: string, db: Database): Promise<void> {
	// Check if config already exists
	const existingConfig = await db.select().from(systemConfig).where(eq(systemConfig.key, key)).get();

	if (existingConfig) {
		// Update existing
		await db
			.update(systemConfig)
			.set({
				value,
				updatedAt: new Date(),
			})
			.where(eq(systemConfig.id, existingConfig.id))
			.run();
	} else {
		// Insert new
		await db
			.insert(systemConfig)
			.values({
				key,
				value,
			})
			.run();
	}
}

/**
 * Apply all derivations for a given base key
 *
 * When user sets a base value (e.g., network.dmz.subnet), compute all derived values
 */
export async function applyDerivations(
	baseKey: string,
	baseValue: string,
	db: Database,
): Promise<void> {
	// Load schema
	const schema = await loadSystemConfigSchema();
	const baseProperty = schema.properties[baseKey];

	if (!baseProperty?.base_value || !baseProperty.derives) {
		// Not a base value, nothing to derive
		return;
	}

	// Get all keys that derive from this base
	const derivedKeys = baseProperty.derives;

	// Build current config map (needed for derivation context)
	const currentConfig = await getAllSystemConfig(db);
	currentConfig[baseKey] = baseValue; // Include new base value

	// Compute and store each derived value
	for (const derivedKey of derivedKeys) {
		const derivedProperty = schema.properties[derivedKey];

		if (!derivedProperty) {
			throw new Error(`Schema missing for derived key: ${derivedKey}`);
		}

		try {
			const derivedValue = resolveDerivedValue(derivedKey, derivedProperty, currentConfig);

			// Store derived value in database
			await setSystemConfig(derivedKey, String(derivedValue), db);

			// Update context for next derivation
			currentConfig[derivedKey] = String(derivedValue);
		} catch (error) {
			console.error(`Failed to derive ${derivedKey}:`, error);
			throw error;
		}
	}
}
