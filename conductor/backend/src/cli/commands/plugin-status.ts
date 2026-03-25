/**
 * Plugin status command - show detailed information about a plugin
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { capabilities, pluginConfigs, plugins, secrets } from '../../db/schema';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin status command
 *
 * Usage: conductor plugin status <id>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handlePluginStatus(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin status <id>`,
    };
  }

  const pluginId = getArg(args, 0);

  if (!pluginId) {
    return {
      success: false,
      error: 'Plugin ID is required',
    };
  }

  const db = getDb();

  // Check if plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();

  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  // Get configuration values
  const configs = db.select().from(pluginConfigs).where(eq(pluginConfigs.pluginId, pluginId)).all();

  // Get secrets (names only, not values)
  const pluginSecrets = db.select().from(secrets).where(eq(secrets.pluginId, pluginId)).all();

  // Get capabilities
  const pluginCapabilities = db
    .select()
    .from(capabilities)
    .where(eq(capabilities.pluginId, pluginId))
    .all();

  // Build sections as multi-line blocks joined by \n\n.
  // The display code in index.ts splits on \n\n and passes each section
  // as a single multi-line string to p.log.message(), avoiding clack's
  // per-line extra spacing.
  const sections: string[] = [];

  // Section 1: Plugin metadata
  const metadataLines = [
    `Plugin: ${plugin.id}`,
    `Name: ${plugin.name}`,
    `Version: ${plugin.version}`,
    `State: ${plugin.state}`,
  ];
  if (plugin.description) {
    metadataLines.push(`Description: ${plugin.description}`);
  }
  metadataLines.push(`Source: ${plugin.sourcePath}`);
  metadataLines.push(`Imported: ${plugin.importedAt.toISOString()}`);
  metadataLines.push(`Updated: ${plugin.updatedAt.toISOString()}`);
  if (plugin.errorMessage) {
    metadataLines.push(`Error: ${plugin.errorMessage}`);
  }
  sections.push(metadataLines.join('\n'));

  // Section 2: Configuration
  if (configs.length > 0) {
    const configLines = ['Configuration:'];
    for (const config of configs) {
      const value = config.valueJson ? JSON.stringify(JSON.parse(config.valueJson)) : config.value;
      configLines.push(`  ${config.key}: ${value}`);
    }
    sections.push(configLines.join('\n'));
  } else {
    sections.push('Configuration: (none)');
  }

  // Section 3: Secrets
  if (pluginSecrets.length > 0) {
    const secretLines = ['Secrets:'];
    for (const secret of pluginSecrets) {
      secretLines.push(`  ${secret.name}: ********`);
    }
    sections.push(secretLines.join('\n'));
  } else {
    sections.push('Secrets: (none)');
  }

  // Section 4: Capabilities
  if (pluginCapabilities.length > 0) {
    const capabilityLines = ['Provides Capabilities:'];
    for (const capability of pluginCapabilities) {
      capabilityLines.push(`  ${capability.capabilityName} (v${capability.version})`);
    }
    sections.push(capabilityLines.join('\n'));
  } else {
    sections.push('Provides Capabilities: (none)');
  }

  return {
    success: true,
    message: sections.join('\n\n'),
    data: {
      plugin,
      configs,
      secrets: pluginSecrets.map((s) => ({ name: s.name })),
      capabilities: pluginCapabilities,
    },
  };
}
