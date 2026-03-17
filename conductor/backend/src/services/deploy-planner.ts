/**
 * Deployment Planning Service
 *
 * Determines what deployment steps are needed based on current state
 */

import type { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { pluginConfigs, plugins } from '../db/schema';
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
}

/**
 * Determine what deployment steps are needed
 * Planning function - analyzes state and returns plan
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
	manifest: PluginManifest,
	db: Database,
): Promise<DeploymentPlan> {
	// Check if Terraform state exists
	const tfStatePath = join(generatedPath, 'terraform', 'terraform.tfstate');
	const hasExistingState = existsSync(tfStatePath);

	// Determine if Terraform execution needed
	// Always run Terraform if no state exists (first deployment)
	// Otherwise, we'll check for changes during execution
	const needsTerraform = !hasExistingState;

	// Extract target host information from plugin config
	const targetHost = await extractTargetHost(pluginId, db);

	return {
		needsTerraform,
		needsSSHWait: needsTerraform, // Wait for SSH only after Terraform creates/modifies infrastructure
		ansiblePlaybook: join(generatedPath, 'ansible', 'playbook.yml'),
		targetHost,
	};
}

/**
 * Extract target host information from plugin configuration
 * Execution function - queries database
 *
 * @param pluginId - Plugin identifier
 * @param db - Database connection
 * @returns Target host information
 */
async function extractTargetHost(
	pluginId: string,
	db: Database,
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

	// Extract IP (container_ip takes precedence over vps_ip)
	let ip = '';
	const containerIp = configMap.get('container_ip');
	const vpsIp = configMap.get('vps_ip');

	if (containerIp) {
		// Container IP format: "10.0.10.10/24" - extract just IP
		ip = containerIp.split('/')[0];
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
