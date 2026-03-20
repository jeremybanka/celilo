/**
 * Deployment Planning Service
 *
 * Determines what deployment steps are needed based on current state
 */

import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import type { DbClient } from '../db/client';
import { pluginConfigs, pluginInfrastructure } from '../db/schema';
import type { PluginManifest } from '../manifest/schema';

export interface DeploymentPlan {
  needsTerraform: boolean;
  needsSSHWait: boolean;
  ansiblePlaybook: string;
  targetHost: {
    hostname: string;
    ip: string;
    user: string;
  };
  // Phase 5: Infrastructure-aware deployment
  infrastructure?: {
    type: 'machine' | 'container_service';
    machineId?: string;
    serviceId?: string;
  };
}

/**
 * Determine what deployment steps are needed
 * Planning function - analyzes state and returns plan
 *
 * Phase 5: Infrastructure-aware planning
 * - Machine infrastructure: skip Terraform (machine already exists)
 * - Container service: run Terraform (need to provision container)
 *
 * @param pluginId - Plugin identifier
 * @param generatedPath - Path to generated artifacts
 * @param manifest - Plugin manifest
 * @param db - Database connection
 * @returns Deployment plan
 */
export async function planDeployment(
  pluginId: string,
  generatedPath: string,
  _manifest: PluginManifest,
  db: DbClient,
): Promise<DeploymentPlan> {
  // Phase 5: Check infrastructure selection
  const infrastructure = await db
    .select()
    .from(pluginInfrastructure)
    .where(eq(pluginInfrastructure.pluginId, pluginId))
    .get();

  if (!infrastructure) {
    throw new Error(
      `No infrastructure selected for plugin ${pluginId}. Run 'conductor plugin generate ${pluginId}' first to select infrastructure (container service or machine) and generate templates.`,
    );
  }

  let needsTerraform: boolean;
  let needsSSHWait: boolean;

  if (infrastructure.infrastructureType === 'machine') {
    // Machine infrastructure: skip Terraform (machine already exists)
    // No SSH wait needed (machine already running)
    needsTerraform = false;
    needsSSHWait = false;
  } else if (infrastructure.infrastructureType === 'container_service') {
    // Container service: run Terraform to provision container
    needsTerraform = true;
    needsSSHWait = true;
  } else {
    throw new Error(`Unknown infrastructure type: ${infrastructure.infrastructureType}`);
  }

  // Extract target host information from plugin config
  const targetHost = await extractTargetHost(pluginId, db);

  return {
    needsTerraform,
    needsSSHWait,
    ansiblePlaybook: join(generatedPath, 'ansible', 'playbook.yml'),
    targetHost,
    // Phase 5: Include infrastructure info in plan
    infrastructure: infrastructure
      ? {
          type: infrastructure.infrastructureType as 'machine' | 'container_service',
          machineId: infrastructure.machineId || undefined,
          serviceId: infrastructure.serviceId || undefined,
        }
      : undefined,
  };
}

/**
 * Extract target host information from plugin configuration
 * Execution function - queries database
 *
 * Phase 10: Must be called AFTER infrastructure variable resolution
 * to pick up infrastructure-derived variables like ip.primary
 *
 * @param pluginId - Plugin identifier
 * @param db - Database connection
 * @returns Target host information
 */
export async function extractTargetHost(
  pluginId: string,
  db: DbClient,
): Promise<{ hostname: string; ip: string; user: string }> {
  // Get plugin configuration
  const configs = await db
    .select()
    .from(pluginConfigs)
    .where(eq(pluginConfigs.pluginId, pluginId))
    .all();

  // Build config map
  const configMap = new Map<string, string>();
  for (const config of configs) {
    const value = config.valueJson || config.value;
    if (value) {
      configMap.set(config.key, value);
    }
  }

  // Extract hostname
  const hostname = configMap.get('hostname') || pluginId;

  // Extract IP - Phase 10: support infrastructure-derived variables
  // Priority: container_ip > ip.primary > vps_ip (backward compatibility)
  let ip = '';
  const containerIp = configMap.get('container_ip');
  const ipPrimary = configMap.get('ip.primary');
  const vpsIp = configMap.get('vps_ip');

  if (containerIp) {
    // Container IP format: "10.0.10.10/24" - extract just IP
    ip = containerIp.split('/')[0];
  } else if (ipPrimary) {
    // Phase 10: infrastructure-derived IP (already plain format)
    ip = ipPrimary;
  } else if (vpsIp) {
    ip = vpsIp;
  }

  // Extract ansible user (defaults to root)
  const user = configMap.get('ansible_user') || 'root';

  return {
    hostname,
    ip,
    user,
  };
}
