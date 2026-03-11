/**
 * System Config Schema Loader
 *
 * Loads and caches the YAML-based system configuration schema
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import YAML from 'yaml';
import type { SystemConfigSchema } from './system-config-schema-types';

let cachedSchema: SystemConfigSchema | null = null;

/**
 * Load system config schema from YAML file
 *
 * @returns System config schema
 */
export async function loadSystemConfigSchema(): Promise<SystemConfigSchema> {
	if (cachedSchema) {
		return cachedSchema;
	}

	// Schema is in conductor/schemas/system_config.yml
	// When run via wrapper script, cwd is conductor/
	// When run directly from backend, cwd is backend/
	let schemaPath = join(process.cwd(), 'schemas', 'system_config.yml');

	// Try to read from primary location
	try {
		const content = await readFile(schemaPath, 'utf-8');
		cachedSchema = YAML.parse(content) as SystemConfigSchema;
		return cachedSchema;
	} catch {
		// Try from backend directory
		schemaPath = join(process.cwd(), '..', 'schemas', 'system_config.yml');
	}

	try {
		const content = await readFile(schemaPath, 'utf-8');
		cachedSchema = YAML.parse(content) as SystemConfigSchema;
		return cachedSchema;
	} catch (error) {
		throw new Error(
			`Failed to load system config schema from ${schemaPath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

/**
 * Clear cached schema (useful for testing)
 */
export function clearSchemaCache(): void {
	cachedSchema = null;
}
