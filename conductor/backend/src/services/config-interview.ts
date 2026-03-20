/**
 * Interactive Configuration Interview Service
 *
 * Prompts users for missing required configuration during deployment
 */

import { promptText, promptPassword, log } from '../cli/prompts';
import { pluginConfigs, secrets } from '../db/schema';
import { encryptSecret } from '../secrets/encryption';
import { getOrCreateMasterKey } from '../secrets/master-key';
import type { createDbClient } from '../db/client';

export interface MissingVariable {
	name: string;
	source: 'user' | 'secret' | 'capability' | 'system';
	description?: string;
}

export interface InterviewResult {
	success: boolean;
	configured: string[];
	error?: string;
}

/**
 * Interview user for missing required configuration
 *
 * @param pluginId - Plugin identifier
 * @param missingVariables - Variables that need to be configured
 * @param db - Database connection
 * @returns Interview result
 */
export async function interviewForMissingConfig(
	pluginId: string,
	missingVariables: MissingVariable[],
	db: ReturnType<typeof createDbClient>,
): Promise<InterviewResult> {
	const configured: string[] = [];

	log.info(`Plugin '${pluginId}' requires configuration. Please provide the following:`);

	for (const variable of missingVariables) {
		try {
			let value: string;

			if (variable.source === 'secret') {
				// Prompt for secret (masked input)
				const message = variable.description
					? `${variable.name} - ${variable.description}:`
					: `${variable.name}:`;

				value = await promptPassword({
					message,
					validate: (val) => {
						if (!val || val.trim() === '') {
							return 'This field is required';
						}
					},
				});

				// Encrypt and store secret
				const masterKey = await getOrCreateMasterKey();
				const encrypted = encryptSecret(value, masterKey);
				await db
					.insert(secrets)
					.values({
						pluginId,
						name: variable.name,
						encryptedValue: encrypted.encryptedValue,
						iv: encrypted.iv,
						authTag: encrypted.authTag,
					})
					.run();

				configured.push(`${variable.name} (secret)`);
			} else {
				// Prompt for regular config (visible input)
				const message = variable.description
					? `${variable.name} - ${variable.description}:`
					: `${variable.name}:`;

				value = await promptText({
					message,
					validate: (val) => {
						if (!val || val.trim() === '') {
							return 'This field is required';
						}
					},
				});

				// Store config
				await db
					.insert(pluginConfigs)
					.values({
						pluginId,
						key: variable.name,
						value,
						valueJson: null,
						createdAt: new Date(),
						updatedAt: new Date(),
					})
					.onConflictDoUpdate({
						target: [pluginConfigs.pluginId, pluginConfigs.key],
						set: {
							value,
							updatedAt: new Date(),
						},
					});

				configured.push(variable.name);
			}
		} catch (error) {
			return {
				success: false,
				configured,
				error: `Failed to configure ${variable.name}: ${error instanceof Error ? error.message : 'Unknown error'}`,
			};
		}
	}

	return {
		success: true,
		configured,
	};
}
