/**
 * Interactive Config Collection
 * Prompts for missing plugin configuration during generate
 */

import { createDbClient } from '../db/client';
import type { VariableDeclare } from '../manifest/schema';
import { setPluginConfigValue } from '../services/plugin-config';
import { promptText, promptPassword, conductorIntro } from './prompts';
import { validateRequired } from './validators';

export interface MissingVariable {
	name: string;
	type: string;
	description: string;
	required: boolean;
	defaultValue?: string | number | boolean;
}

/**
 * Prompt user for missing configuration values
 *
 * @param pluginId - Plugin identifier
 * @param missingVars - List of missing variables from manifest
 * @param db - Database connection
 * @returns True if all values collected successfully
 */
export async function promptForMissingConfig(
	pluginId: string,
	missingVars: VariableDeclare[],
	db: ReturnType<typeof createDbClient>,
): Promise<boolean> {
	await conductorIntro(`🔧 Configuration needed for ${pluginId}`);

	console.log(`\nThe following configuration is required:\n`);

	for (const variable of missingVars) {
		try {
			let value: string;

			// Use password prompt for secret types
			if (variable.type === 'secret') {
				value = await promptPassword({
					message: `${variable.name}`,
					validate: validateRequired(variable.name),
				});
			} else {
				// Regular text prompt for other types
				const placeholder = variable.default
					? String(variable.default)
					: variable.description || '';

				value = await promptText({
					message: variable.name,
					placeholder,
					validate: variable.required
						? validateRequired(variable.name)
						: undefined,
				});
			}

			// Store the configuration
			await setPluginConfigValue(pluginId, variable.name, value, db);
			console.log(`  ✓ Saved ${variable.name}`);
		} catch (error) {
			console.error(
				`\n✗ Failed to save ${variable.name}: ${error instanceof Error ? error.message : String(error)}`,
			);
			return false;
		}
	}

	console.log('\n✅ Configuration saved successfully!\n');
	return true;
}
