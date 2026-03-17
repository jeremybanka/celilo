/**
 * Terraform Plan Safety Validation
 *
 * Parses Terraform plan output and validates that only safe operations are planned.
 *
 * Phase 0 Safety Rules:
 * - Only CREATE operations allowed
 * - Only proxmox_lxc and proxmox_vm resource types allowed
 * - No UPDATE operations (coming in future phase)
 * - No DELETE operations
 * - No REPLACE operations
 */

export interface PlanSafetyResult {
	safe: boolean;
	error?: string;
	actions: TerraformAction[];
}

export interface TerraformAction {
	resourceType: string;
	resourceName: string;
	action: 'create' | 'update' | 'delete' | 'replace';
}

/**
 * Parse and validate Terraform plan for safety
 * Policy function - validates plan adheres to safety rules
 *
 * @param planOutput - Terraform plan output (from terraform plan -no-color)
 * @returns Safety validation result
 */
export function validateTerraformPlanSafety(planOutput: string): PlanSafetyResult {
	const actions = parseTerraformPlan(planOutput);

	// Check each action against safety rules
	for (const action of actions) {
		// Rule 1: Only proxmox resources allowed
		if (
			!action.resourceType.startsWith('proxmox_lxc') &&
			!action.resourceType.startsWith('proxmox_vm')
		) {
			return {
				safe: false,
				error: `Unexpected resource type: ${action.resourceType}\nOnly proxmox_lxc and proxmox_vm resources are allowed.`,
				actions,
			};
		}

		// Rule 2: Only CREATE operations allowed (Phase 0)
		if (action.action !== 'create') {
			return {
				safe: false,
				error: formatUnsafeOperationError(action),
				actions,
			};
		}
	}

	return { safe: true, actions };
}

/**
 * Parse Terraform plan output to extract resource actions
 * Policy function - pure parsing logic
 *
 * Terraform plan format examples:
 *   # proxmox_lxc.caddy will be created
 *   # proxmox_lxc.caddy will be updated in-place
 *   # proxmox_lxc.caddy will be updated in-place (some changes)
 *   # proxmox_lxc.caddy must be replaced
 *   # proxmox_lxc.caddy will be destroyed
 *   # proxmox_lxc.caddy must be replaced (forces new resource)
 *
 * @param planOutput - Terraform plan output text
 * @returns Array of parsed actions
 */
export function parseTerraformPlan(planOutput: string): TerraformAction[] {
	const actions: TerraformAction[] = [];
	const lines = planOutput.split('\n');

	// Regex patterns for Terraform plan actions
	const createPattern = /^#\s+([\w_]+)\.([\w_-]+)\s+will be created$/;
	const updatePattern = /^#\s+([\w_]+)\.([\w_-]+)\s+will be updated/;
	const replacePattern = /^#\s+([\w_]+)\.([\w_-]+)\s+must be replaced/;
	const deletePattern = /^#\s+([\w_]+)\.([\w_-]+)\s+will be destroyed$/;

	for (const line of lines) {
		const trimmed = line.trim();

		// Try each pattern in order (replace must come before update since replace contains "must be")
		let match = trimmed.match(replacePattern);
		if (match) {
			actions.push({
				resourceType: match[1],
				resourceName: match[2],
				action: 'replace',
			});
			continue;
		}

		match = trimmed.match(createPattern);
		if (match) {
			actions.push({
				resourceType: match[1],
				resourceName: match[2],
				action: 'create',
			});
			continue;
		}

		match = trimmed.match(updatePattern);
		if (match) {
			actions.push({
				resourceType: match[1],
				resourceName: match[2],
				action: 'update',
			});
			continue;
		}

		match = trimmed.match(deletePattern);
		if (match) {
			actions.push({
				resourceType: match[1],
				resourceName: match[2],
				action: 'delete',
			});
			continue;
		}
	}

	return actions;
}

/**
 * Format error message for unsafe operations
 * Presentation function - formats output for user
 *
 * @param action - Terraform action that failed validation
 * @returns Formatted error message
 */
function formatUnsafeOperationError(action: TerraformAction): string {
	const lines = [
		`Unsafe operation: ${action.action} on ${action.resourceType}.${action.resourceName}`,
		'',
		'Only CREATE operations are allowed in Phase 0.',
	];

	if (action.action === 'update') {
		lines.push('UPDATE operations coming in future phase.');
		lines.push('');
		lines.push('To fix: Recreate the resource or wait for Phase 1 UPDATE support.');
	} else if (action.action === 'delete') {
		lines.push('DELETE operations are never auto-approved.');
		lines.push('');
		lines.push('To fix: Remove the resource manually or use terraform destroy.');
	} else if (action.action === 'replace') {
		lines.push('REPLACE operations require explicit approval.');
		lines.push('');
		lines.push('To fix: Review what triggered the replacement and decide if it should proceed.');
	}

	return lines.join('\n');
}
