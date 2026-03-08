/**
 * System config command
 */

import Ajv from 'ajv';
import { eq } from 'drizzle-orm';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDb } from '../../db/client';
import { systemConfig } from '../../db/schema';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

const ajv = new Ajv({ allErrors: true, strict: false });

let systemConfigSchema: Record<string, unknown> | null = null;

/**
 * Load system config schema
 */
async function loadSystemConfigSchema(): Promise<Record<string, unknown>> {
	if (systemConfigSchema) {
		return systemConfigSchema;
	}

	// Schema is in conductor/schemas/system_config.json
	// When run via wrapper script, cwd is conductor/
	// When run directly from backend, cwd is backend/
	let schemaPath = join(process.cwd(), 'schemas', 'system_config.json');

	// If not found, try from backend directory
	try {
		await readFile(schemaPath, 'utf-8');
	} catch {
		schemaPath = join(process.cwd(), '..', 'schemas', 'system_config.json');
	}

	const schemaContent = await readFile(schemaPath, 'utf-8');
	systemConfigSchema = JSON.parse(schemaContent) as Record<string, unknown>;

	return systemConfigSchema;
}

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

	// Load and validate against system config schema
	try {
		const schema = await loadSystemConfigSchema();
		const properties = schema.properties as Record<string, unknown> | undefined;

		if (!properties) {
			return {
				success: false,
				error: 'System config schema is invalid (no properties defined)',
			};
		}

		// Check if key exists in schema
		if (!properties[key]) {
			const validKeys = Object.keys(properties).sort().join('\n  ');
			return {
				success: false,
				error: `Invalid system config key '${key}'.\n\nValid keys:\n  ${validKeys}`,
			};
		}

		// Parse value to correct type based on schema
		const propertySchema = properties[key] as Record<string, unknown>;
		const schemaType = propertySchema.type as string | undefined;

		let parsedValue: string | number | boolean = value;
		if (schemaType === 'integer' || schemaType === 'number') {
			parsedValue = Number(value);
			if (Number.isNaN(parsedValue)) {
				return {
					success: false,
					error: `Value must be a ${schemaType}: ${value}`,
				};
			}
		} else if (schemaType === 'boolean') {
			if (value === 'true') parsedValue = true;
			else if (value === 'false') parsedValue = false;
			else {
				return {
					success: false,
					error: `Value must be boolean (true/false): ${value}`,
				};
			}
		}

		// Validate parsed value against property schema
		const validate = ajv.compile(propertySchema);
		const valid = validate(parsedValue);

		if (!valid && validate.errors) {
			const errors = validate.errors.map((err) => {
				const path = err.instancePath ? `${err.instancePath} ` : '';
				return `${path}${err.message}`;
			});
			return {
				success: false,
				error: `Validation error for '${key}':\n  ${errors.join('\n  ')}`,
			};
		}

		// Store as string in database (for consistency)
		// Note: All system config values are stored as strings
		// Consumers must parse them based on their expected type
	} catch (err) {
		// Schema loading error
		return {
			success: false,
			error: `Failed to load system config schema: ${err instanceof Error ? err.message : String(err)}`,
		};
	}

	const db = getDb();

	// Check if config already exists
	const existingConfig = db
		.select()
		.from(systemConfig)
		.where(eq(systemConfig.key, key))
		.get();

	if (existingConfig) {
		// Update existing config
		db.update(systemConfig)
			.set({
				value,
				updatedAt: new Date(),
			})
			.where(eq(systemConfig.id, existingConfig.id))
			.run();

		return {
			success: true,
			message: `Updated system config: ${key} = ${value}`,
		};
	}

	// Insert new config
	db.insert(systemConfig)
		.values({
			key,
			value,
		})
		.run();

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
