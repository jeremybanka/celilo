/**
 * Module status command - show detailed information about a module
 */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { capabilities, moduleConfigs, modules, secrets } from '../../db/schema';
import { getArg, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle module status command
 *
 * Usage: celilo module status <id>
 *
 * @param args - Command arguments
 * @returns Command result
 */
export async function handleModuleStatus(args: string[]): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: celilo module status <id>`,
    };
  }

  const moduleId = getArg(args, 0);

  if (!moduleId) {
    return {
      success: false,
      error: 'Module ID is required',
    };
  }

  const db = getDb();

  // Check if module exists
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();

  if (!module) {
    return {
      success: false,
      error: `Module not found: ${moduleId}`,
    };
  }

  // Get configuration values
  const configs = db.select().from(moduleConfigs).where(eq(moduleConfigs.moduleId, moduleId)).all();

  // Get secrets (names only, not values)
  const moduleSecrets = db.select().from(secrets).where(eq(secrets.moduleId, moduleId)).all();

  // Get capabilities
  const moduleCapabilities = db
    .select()
    .from(capabilities)
    .where(eq(capabilities.moduleId, moduleId))
    .all();

  // Build sections as multi-line blocks joined by \n\n.
  // The display code in index.ts splits on \n\n and passes each section
  // as a single multi-line string to p.log.message(), avoiding clack's
  // per-line extra spacing.
  const sections: string[] = [];

  // Section 1: Module metadata
  const metadataLines = [
    `Module: ${module.id}`,
    `Name: ${module.name}`,
    `Version: ${module.version}`,
    `State: ${module.state}`,
  ];
  if (module.description) {
    metadataLines.push(`Description: ${module.description}`);
  }
  metadataLines.push(`Source: ${module.sourcePath}`);
  metadataLines.push(`Imported: ${module.importedAt.toISOString()}`);
  metadataLines.push(`Updated: ${module.updatedAt.toISOString()}`);
  if (module.errorMessage) {
    metadataLines.push(`Error: ${module.errorMessage}`);
  }
  sections.push(metadataLines.join('\n'));

  // Section 2: Configuration
  if (configs.length > 0) {
    const configLines = ['Configuration:'];
    for (const config of configs) {
      // `value` is the human-readable display form (e.g. "test-host"
      // for a string, "2222" for a number, JSON-stringified for
      // complex types) — populated by upsertModuleConfig alongside
      // the canonical valueJson. Using it here keeps the status
      // output free of JSON-quote noise around primitives.
      configLines.push(`  ${config.key}: ${config.value}`);
    }
    sections.push(configLines.join('\n'));
  } else {
    sections.push('Configuration: (none)');
  }

  // Section 3: Secrets
  if (moduleSecrets.length > 0) {
    const secretLines = ['Secrets:'];
    for (const secret of moduleSecrets) {
      secretLines.push(`  ${secret.name}: ********`);
    }
    sections.push(secretLines.join('\n'));
  } else {
    sections.push('Secrets: (none)');
  }

  // Section 4: Capabilities
  if (moduleCapabilities.length > 0) {
    const capabilityLines = ['Provides Capabilities:'];
    for (const capability of moduleCapabilities) {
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
      module,
      configs,
      secrets: moduleSecrets.map((s) => ({ name: s.name })),
      capabilities: moduleCapabilities,
    },
  };
}
