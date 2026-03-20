/**
 * Plugin generate command
 */

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import {
  promptForMissingCapabilitySecrets,
  validateCapabilitySecrets,
} from '../../capabilities/secret-validation';
import { getDb } from '../../db/client';
import { pluginConfigs, plugins } from '../../db/schema';
import type { PluginManifest } from '../../manifest/schema';
import { interviewForMissingSecrets, validatePluginSecrets } from '../../services/config-interview';
import { getPluginBuildStatus, verifyArtifactsExist } from '../../services/plugin-build';
import { generateTemplates } from '../../templates/generator';
import { promptForMissingConfig } from '../interactive-config';
import { getArg, getFlag, validateRequiredArgs } from '../parser';
import type { CommandResult } from '../types';

/**
 * Handle plugin generate command
 *
 * Usage: conductor plugin generate <plugin-id> [--output <path>]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handlePluginGenerate(
  args: string[],
  flags: Record<string, string | boolean>,
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin generate <plugin-id> [--output <path>]`,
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

  // Get plugin path and output path
  const pluginPath = plugin.sourcePath;

  // Check if plugin files exist (may have been deleted from /tmp)
  if (!existsSync(pluginPath)) {
    return {
      success: false,
      error: `Plugin files not found at: ${pluginPath}\n\nThe plugin files may have been deleted (e.g., /tmp cleanup).\n\nTo fix this:\n  1. Remove the plugin: conductor plugin remove ${pluginId}\n  2. Re-import it: conductor plugin import <original-plugin-path>\n  3. Reconfigure if needed: conductor plugin config set ${pluginId} <key> <value>\n  4. Regenerate: conductor plugin generate ${pluginId}`,
    };
  }

  // Check if plugin requires build step
  const manifest = plugin.manifestData as PluginManifest;
  if (manifest.build) {
    const buildStatus = await getPluginBuildStatus(pluginId, db);

    if (!buildStatus || buildStatus.status !== 'success') {
      return {
        success: false,
        error:
          `Plugin ${pluginId} requires build step before generation.\n\n` +
          `Run: conductor plugin build ${pluginId}`,
      };
    }

    // Verify artifacts still exist
    if (buildStatus.artifacts.length > 0) {
      const artifactsValid = verifyArtifactsExist(buildStatus.artifacts);

      if (!artifactsValid) {
        return {
          success: false,
          error: `Build artifacts missing or invalid.\n\nRebuild: conductor plugin build ${pluginId}`,
        };
      }
    }
  }

  const outputPathFlag = getFlag(flags, 'output', '');
  const outputPath = outputPathFlag || `${pluginPath}/generated`;
  const resolvedOutputPath = resolve(outputPath);

  // Check for missing capability secrets
  const secretValidation = await validateCapabilitySecrets(pluginId, db.$client);

  if (!secretValidation.success) {
    // If missing secrets and in interactive mode, prompt user
    if (process.stdin.isTTY && secretValidation.missingSecrets) {
      const promptResult = await promptForMissingCapabilitySecrets(
        pluginId,
        secretValidation.missingSecrets,
        db.$client,
      );

      if (!promptResult.success) {
        return {
          success: false,
          error: promptResult.error || 'Failed to collect capability secrets',
        };
      }
    } else {
      // Non-interactive: error with helpful message
      return {
        success: false,
        error: secretValidation.error || 'Missing capability secrets',
      };
    }
  }

  // Check for missing plugin secrets
  const pluginSecretsMissing = await validatePluginSecrets(pluginId, db);

  if (pluginSecretsMissing.length > 0) {
    // Always try to interview for missing secrets
    // Auto-generated secrets work in non-interactive mode
    const result = await interviewForMissingSecrets(pluginId, pluginSecretsMissing, db);
    if (!result.success) {
      return {
        success: false,
        error: result.error || 'Failed to collect plugin secrets',
      };
    }
  }

  // Try to generate templates
  let result = await generateTemplates({
    pluginId,
    pluginPath,
    outputPath: resolvedOutputPath,
    db,
  });

  // If missing config, prompt for it and retry
  if (!result.success && result.error?.includes('Missing required configuration')) {
    // Get missing required variables
    const requiredVars = manifest.variables?.declares?.filter((v) => v.required) || [];

    if (requiredVars.length > 0) {
      // Get current plugin configuration
      const configs = db
        .select()
        .from(pluginConfigs)
        .where(eq(pluginConfigs.pluginId, pluginId))
        .all();

      const configMap = new Map(configs.map((c) => [c.key, c.value || c.valueJson]));

      // Find missing variables
      const missingVars = requiredVars.filter((v) => !configMap.has(v.name));

      if (missingVars.length > 0) {
        // Only prompt if in interactive mode
        if (!process.stdin.isTTY) {
          // Non-interactive: return error
          return {
            success: false,
            error: result.error || 'Missing required configuration',
          };
        }

        // Prompt for missing config
        const collected = await promptForMissingConfig(pluginId, missingVars, db);

        if (!collected) {
          return {
            success: false,
            error: 'Failed to collect required configuration',
          };
        }

        // Retry generation with new config
        result = await generateTemplates({
          pluginId,
          pluginPath,
          outputPath: resolvedOutputPath,
          db,
        });
      }
    }
  }

  if (!result.success) {
    return {
      success: false,
      error: result.error,
      details: result.details,
    };
  }

  // Build infrastructure info message
  let infrastructureMsg = '';
  if (result.infrastructure) {
    const infra = result.infrastructure;

    if (infra.type === 'machine') {
      infrastructureMsg = `\n📦 Infrastructure: Existing machine "${infra.machineName || infra.machineId}" (zone: ${infra.zone})`;
    } else if (infra.type === 'container_service') {
      infrastructureMsg = `\n📦 Infrastructure: Container service "${infra.serviceName || infra.serviceId}" (zone: ${infra.zone})`;
    }
  }

  const filesList = result.files.map((f) => `  - ${f.path}`).join('\n');

  return {
    success: true,
    message: `Successfully generated ${result.files.length} files:\n${filesList}\n\nOutput: ${result.outputPath}${infrastructureMsg}`,
    data: {
      fileCount: result.files.length,
      outputPath: result.outputPath,
      files: result.files,
      infrastructure: result.infrastructure,
    },
  };
}
