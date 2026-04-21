/**
 * Module remove command
 *
 * Removes a module, destroying infrastructure if present.
 * Requires confirmation for infrastructure modules unless --force is passed.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { eq, ne } from 'drizzle-orm';
import { getDb } from '../../db/client';
import { capabilities as capabilitiesTable, moduleInfrastructure, modules } from '../../db/schema';
import { deallocateForModule } from '../../ipam/auto-allocator';
import { ModuleManifestSchema } from '../../manifest/schema';
import { executeBuildWithProgress } from '../../services/build-stream';
import { getContainerService, getServiceCredentials } from '../../services/container-service';
import { getArg, hasFlag, validateRequiredArgs } from '../parser';
import { log, promptConfirm } from '../prompts';
import type { CommandResult } from '../types';

/**
 * Handle module remove command
 *
 * Usage: celilo module remove <id> [--force]
 *
 * @param args - Command arguments
 * @param flags - Command flags
 * @returns Command result
 */
export async function handleModuleRemove(
  args: string[],
  flags: Record<string, string | boolean> = {},
): Promise<CommandResult> {
  // Validate arguments
  const error = validateRequiredArgs(args, 1);
  if (error) {
    return {
      success: false,
      error: `${error}\n\nUsage: celilo module remove <id> [--force]`,
    };
  }

  const moduleId = getArg(args, 0);

  if (!moduleId) {
    return {
      success: false,
      error: 'Module ID is required',
    };
  }

  const force = hasFlag(flags, 'force');
  const db = getDb();

  // Check if module exists
  const module = db.select().from(modules).where(eq(modules.id, moduleId)).get();

  if (!module) {
    return {
      success: false,
      error: `Module not found: ${moduleId}`,
    };
  }

  // Check if any other installed module requires a capability this module provides
  const providedCapabilities = db
    .select()
    .from(capabilitiesTable)
    .where(eq(capabilitiesTable.moduleId, moduleId))
    .all();

  if (providedCapabilities.length > 0) {
    const providedNames = new Set(providedCapabilities.map((c) => c.capabilityName));
    const otherModules = db.select().from(modules).where(ne(modules.id, moduleId)).all();

    const dependents = otherModules
      .filter((m) => {
        const parsed = ModuleManifestSchema.safeParse(m.manifestData);
        if (!parsed.success) return false;
        return (parsed.data.requires?.capabilities ?? []).some((req) =>
          providedNames.has(req.name),
        );
      })
      .map((m) => m.id);

    if (dependents.length > 0) {
      return {
        success: false,
        error: `Cannot remove '${moduleId}': the following installed modules depend on its capabilities: ${dependents.join(', ')}`,
      };
    }
  }

  // Check if module has infrastructure that needs to be destroyed
  const infra = db
    .select()
    .from(moduleInfrastructure)
    .where(eq(moduleInfrastructure.moduleId, moduleId))
    .get();

  const terraformDir = join(module.sourcePath, 'generated', 'terraform');
  const hasTerraformState = existsSync(join(terraformDir, 'terraform.tfstate'));

  if (infra && hasTerraformState) {
    // Module has infrastructure — need to destroy it
    if (!force) {
      const confirmed = await promptConfirm({
        message: `Module '${moduleId}' has deployed infrastructure. This will run terraform destroy to remove it. Continue?`,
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
    log.info(`Destroying infrastructure for ${moduleId}...`);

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

  // Remove DNS record (if dns_internal is available)
  try {
    const { autoDeregisterDns } = await import('../../services/dns-auto-register');
    await autoDeregisterDns(moduleId, db, log);
  } catch {
    // Non-fatal -- continue with removal
  }

  // Deallocate IPAM resources (if any)
  await deallocateForModule(moduleId, db);

  // Delete module (cascade will remove configs, secrets, capabilities, infrastructure records)
  db.delete(modules).where(eq(modules.id, moduleId)).run();

  return {
    success: true,
    message: `Successfully removed module: ${moduleId}`,
  };
}
