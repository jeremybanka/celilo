/**
 * System config command
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { systemConfig } from '../../db/schema';
import { applyDerivations } from '../../services/system-config-derivation';
import { loadSystemConfigSchema } from '../../services/system-config-schema-loader';
import { validateKey, validateValue } from '../../services/system-config-validator';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle system config set command
 *
 * Usage: conductor system config set <key> <value>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleSystemConfigSet(args: string[]): Promise<CommandResult> {
	// Validate arguments
	const error = validateRequiredArgs(args, 2);
	if (error) {
		return {
			success: false,
			error: `${error}\n\nUsage: conductor system config set <key> <value>`,
		};
	}

	const key = getArg(args, 0);
	const value = getArg(args, 1);

	if (!key || !value) {
		return {
			success: false,
			error: 'Key and value are required',
		};
	}

	// Load schema
	const schema = await loadSystemConfigSchema();

	// Validate key exists
	const keyValidation = validateKey(key, schema);
	if (!keyValidation.valid) {
		return { success: false, error: keyValidation.error };
	}

	// Validate value
	const valueValidation = validateValue(key, value, schema.properties[key]);
	if (!valueValidation.valid) {
		return { success: false, error: valueValidation.error };
	}

	const db = getDb();

	// Store value in database
	const existingConfig = await db.select().from(systemConfig).where(eq(systemConfig.key, key)).get();

	if (existingConfig) {
		// Update existing config
		await db
			.update(systemConfig)
			.set({
				value,
				updatedAt: new Date(),
			})
			.where(eq(systemConfig.id, existingConfig.id))
			.run();
	} else {
		// Insert new config
		await db
			.insert(systemConfig)
			.values({
				key,
				value,
			})
			.run();
	}

	// Apply derivations if this is a base value
	try {
		await applyDerivations(key, value, db);
	} catch (err) {
		return {
			success: false,
			error: `Failed to apply derivations: ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	return {
		success: true,
		message: `Set system config: ${key} = ${value}`,
	};
}

/**
 * Handle system config get command
 *
 * Usage: conductor system config get [key]
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleSystemConfigGet(args: string[]): Promise<CommandResult> {
	const key = getArg(args, 0);
	const db = getDb();

	if (key) {
		// Get specific config value
		const config = db.select().from(systemConfig).where(eq(systemConfig.key, key)).get();

		if (!config) {
			return {
				success: false,
				error: `System config key not found: ${key}`,
			};
		}

		return {
			success: true,
			message: `${key} = ${config.value}`,
			data: { key, value: config.value },
		};
	}

	// Get all system config
	const configs = db.select().from(systemConfig).all();

	if (configs.length === 0) {
		return {
			success: true,
			message: 'No system configuration set',
		};
	}

	const lines = ['System configuration:', ''];
	for (const config of configs) {
		lines.push(`${config.key} = ${config.value}`);
		if (config.description) {
			lines.push(`  ${config.description}`);
		}
	}

	return {
		success: true,
		message: lines.join('\n'),
		data: configs,
	};
}
