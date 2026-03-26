/**
 * Plugin remove command
 *
 * Removes a plugin, destroying infrastructure if present.
 * Requires confirmation for infrastructure plugins unless --force is passed.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { pluginInfrastructure, plugins } from '../../db/schema';
import { deallocateForPlugin } from '../../ipam/auto-allocator';
import { executeBuildWithProgress } from '../../services/build-stream';
import { getContainerService, getServiceCredentials } from '../../services/container-service';
import { getArg, hasFlag, validateRequiredArgs } from '../parser';
import { log, promptConfirm } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle plugin remove command
 *
 * Usage: conductor plugin remove <id> [--force]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handlePluginRemove(
  args: string[],
  flags: Record<string, string | boolean> = {},
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: conductor plugin remove <id> [--force]`,
    };
  }

  const pluginId = getArg(args, 0);

  if (!pluginId) {
    return {
      success: false,
      error: 'Plugin ID is required',
    };
  }

  const force = hasFlag(flags, 'force');
  const db = getDb();

  // Check if plugin exists
  const plugin = db.select().from(plugins).where(eq(plugins.id, pluginId)).get();

  if (!plugin) {
    return {
      success: false,
      error: `Plugin not found: ${pluginId}`,
    };
  }

  // Check if plugin has infrastructure that needs to be destroyed
  const infra = db
    .select()
    .from(pluginInfrastructure)
    .where(eq(pluginInfrastructure.pluginId, pluginId))
    .get();

  const terraformDir = join(plugin.sourcePath, 'generated', 'terraform');
  const hasTerraformState = existsSync(join(terraformDir, 'terraform.tfstate'));

  if (infra && hasTerraformState) {
    // Plugin has infrastructure — need to destroy it
    if (!force) {
      const confirmed = await promptConfirm({
        message: `Plugin '${pluginId}' has deployed infrastructure. This will run terraform destroy to remove it. Continue?`,
      });

      if (!confirmed) {
        return {
          success: false,
          error: 'Removal cancelled',
        };
      }
    }

    // Build Terraform env vars (need service credentials for destroy)
    const terraformEnvVars: Record<string, string> = {
      TF_IN_AUTOMATION: '1',
    };

    if (infra.infrastructureType === 'container_service' && infra.serviceId) {
      const service = await getContainerService(infra.serviceId);
      if (service) {
        const credentials = await getServiceCredentials(infra.serviceId);
        if (service.providerName === 'digitalocean' && 'api_token' in credentials) {
          terraformEnvVars.TF_VAR_digitalocean_token = credentials.api_token;
        } else if (service.providerName === 'proxmox' && 'api_url' in credentials) {
          terraformEnvVars.TF_VAR_proxmox_api_url = credentials.api_url;
          terraformEnvVars.TF_VAR_proxmox_token_id = credentials.api_token_id;
          terraformEnvVars.TF_VAR_proxmox_token_secret = credentials.api_token_secret;
        }
      }
    }

    // Run terraform destroy
    log.info(`Destroying infrastructure for ${pluginId}...`);

    const initResult = await executeBuildWithProgress({
      command: 'terraform',
      args: ['init', '-upgrade'],
      cwd: terraformDir,
      title: 'Initializing Terraform',
      env: terraformEnvVars,
    });

    if (!initResult.success) {
      return {
        success: false,
        error: `Terraform init failed: ${initResult.error}`,
      };
    }

    const destroyResult = await executeBuildWithProgress({
      command: 'terraform',
      args: ['destroy', '-auto-approve', '-no-color'],
      cwd: terraformDir,
      title: 'Destroying infrastructure',
      env: terraformEnvVars,
    });

    if (!destroyResult.success) {
      return {
        success: false,
        error: `Terraform destroy failed: ${destroyResult.error}\n\nInfrastructure may still exist. Check your provider console.`,
      };
    }

    log.success('Infrastructure destroyed');
  }

  // Deallocate IPAM resources (if any)
  await deallocateForPlugin(pluginId, db);

  // Delete plugin (cascade will remove configs, secrets, capabilities, infrastructure records)
  db.delete(plugins).where(eq(plugins.id, pluginId)).run();

  return {
    success: true,
    message: `Successfully removed plugin: ${pluginId}`,
  };
}
