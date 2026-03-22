/**
 * Proxmox State Recovery Service
 *
 * Handles state drift scenarios where Terraform state and plugin_configs are out of sync.
 * This typically occurs when containers are deleted outside Terraform and then recreated.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { log } from '../cli/prompts';
import type { DbClient } from '../db/client';
import { pluginConfigs } from '../db/schema';

/**
 * Terraform state file structure (subset we care about)
 */
interface TerraformState {
  resources?: Array<{
    type: string;
    name: string;
    instances?: Array<{
      attributes?: {
        vmid?: number;
        network?: Array<{
          ip?: string;
        }>;
      };
    }>;
  }>;
}

/**
 * Ensure plugin_configs has vmid and container_ip from Terraform state
 * This recovers from state drift scenarios where container was deleted/recreated
 *
 * @param pluginId - Plugin identifier
 * @param terraformDir - Terraform working directory
 * @param db - Database connection
 */
export async function ensureProxmoxConfigFromState(
  pluginId: string,
  terraformDir: string,
  db: DbClient,
): Promise<void> {
  // Check if vmid and container_ip already exist
  const existingVmid = await db
    .select()
    .from(pluginConfigs)
    .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, 'vmid')))
    .get();

  const existingContainerIp = await db
    .select()
    .from(pluginConfigs)
    .where(and(eq(pluginConfigs.pluginId, pluginId), eq(pluginConfigs.key, 'container_ip')))
    .get();

  // If both exist, no recovery needed
  if (existingVmid && existingContainerIp) {
    return;
  }

  // Read Terraform state file
  const statePath = join(terraformDir, 'terraform.tfstate');
  let stateContent: string;
  try {
    stateContent = await readFile(statePath, 'utf-8');
  } catch (error) {
    throw new Error(
      `Failed to read Terraform state for recovery: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
  }

  let state: TerraformState;
  try {
    state = JSON.parse(stateContent) as TerraformState;
  } catch (error) {
    throw new Error(
      `Failed to parse Terraform state: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
  }

  // Find proxmox_lxc resource
  const lxcResource = state.resources?.find((r) => r.type === 'proxmox_lxc');
  if (!lxcResource || !lxcResource.instances || lxcResource.instances.length === 0) {
    throw new Error('No proxmox_lxc resource found in Terraform state');
  }

  const attributes = lxcResource.instances[0].attributes;
  if (!attributes) {
    throw new Error('No attributes found in proxmox_lxc resource');
  }

  const vmid = attributes.vmid;
  const containerIp = attributes.network?.[0]?.ip;

  if (!vmid) {
    throw new Error('vmid not found in Terraform state');
  }

  if (!containerIp) {
    throw new Error('container IP not found in Terraform state');
  }

  // Store in plugin_configs (recovery)
  log.warn('  Recovering vmid and container_ip from Terraform state...');

  if (!existingVmid) {
    await db
      .insert(pluginConfigs)
      .values({
        pluginId,
        key: 'vmid',
        value: vmid.toString(),
      })
      .onConflictDoUpdate({
        target: [pluginConfigs.pluginId, pluginConfigs.key],
        set: { value: vmid.toString() },
      })
      .run();
  }

  if (!existingContainerIp) {
    await db
      .insert(pluginConfigs)
      .values({
        pluginId,
        key: 'container_ip',
        value: containerIp,
      })
      .onConflictDoUpdate({
        target: [pluginConfigs.pluginId, pluginConfigs.key],
        set: { value: containerIp },
      })
      .run();
  }

  log.success(`  Recovered: vmid=${vmid}, container_ip=${containerIp}`);
}
