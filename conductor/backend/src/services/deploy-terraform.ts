/**
 * Terraform Execution Service
 *
 * Executes Terraform workflow with safety validation and streaming progress
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { validateTerraformPlanSafety } from './terraform-safety';
import { executeBuildWithProgress } from './build-stream';

export interface TerraformResult {
	success: boolean;
	output: string;
	error?: string;
	exitCode?: number;
}

/**
 * Execute Terraform workflow with safety validation and streaming progress
 * Execution function - performs infrastructure provisioning
 *
 * @param generatedPath - Path to generated plugin artifacts
 * @param phases - Phase tracking object to update during execution
 * @returns Terraform execution result
 */
export async function executeTerraform(
	generatedPath: string,
	phases?: {
		terraformInit?: boolean;
		terraformPlan?: boolean;
		terraformApply?: boolean;
	},
): Promise<TerraformResult> {
	const terraformDir = join(generatedPath, 'terraform');

	// 1. Always run terraform init -upgrade
	// This ensures provider versions are updated when templates change
	// It's idempotent and safe to run on every deployment
	const initResult = await executeTerraformCommand(
		'init',
		['-upgrade'],
		terraformDir,
		'Initializing Terraform',
	);
	if (!initResult.success) {
		if (phases) phases.terraformInit = false;
		return initResult;
	}

	if (phases) phases.terraformInit = true;

	// 2. Run terraform plan with streaming progress
	const planResult = await executeBuildWithProgress({
		command: 'terraform',
		args: ['plan', '-detailed-exitcode', '-no-color'],
		cwd: terraformDir,
		title: 'Planning infrastructure',
		env: {
			TF_IN_AUTOMATION: '1', // Disable interactive prompts
		},
	});

	// Terraform plan exit codes:
	// 0 = no changes
	// 1 = error
	// 2 = changes present (success!)
	const planExitCode = planResult.exitCode;

	if (planExitCode !== 0 && planExitCode !== 2) {
		// Actual error (exit code 1 or other)
		console.error('\nTerraform plan failed:\n');
		console.error(planResult.output);

		if (phases) phases.terraformPlan = false;
		return {
			success: false,
			output: planResult.output,
			error: `Terraform plan failed (exit code ${planExitCode})`,
			exitCode: planExitCode,
		};
	}

	if (phases) phases.terraformPlan = true;

	// Check exit code: 0 = no changes, 2 = changes present
	if (planExitCode === 0) {
		console.log('✓ No infrastructure changes needed');
		if (phases) phases.terraformApply = true;
		return { success: true, output: planResult.output, exitCode: 0 };
	}

	// Exit code 2 = changes present, validate safety
	const safetyCheck = validateTerraformPlanSafety(planResult.output);
	if (!safetyCheck.safe) {
		if (phases) phases.terraformApply = false;
		return {
			success: false,
			output: planResult.output,
			error: safetyCheck.error,
			exitCode: 2,
		};
	}

	// 3. Run terraform apply with streaming progress
	const applyResult = await executeTerraformCommand('apply', ['-auto-approve'], terraformDir, 'Applying infrastructure');

	if (!applyResult.success) {
		// Check if failure is due to "already exists" - this happens when Terraform
		// loses connection during creation but the resource was actually created
		if (applyResult.output.includes('already exists')) {
			console.log('⚠ Resource already exists - attempting automatic recovery...');

			// Try to import existing resource into state
			const importResult = await attemptAutoImport(terraformDir, applyResult.output);

			if (importResult.success) {
				console.log('✓ Resource imported into Terraform state');
				console.log('  Retrying deployment...');

				// Retry apply after successful import
				const retryResult = await executeTerraformCommand(
					'apply',
					['-auto-approve'],
					terraformDir,
					'Applying infrastructure',
				);

				if (!retryResult.success) {
					if (phases) phases.terraformApply = false;
					return retryResult;
				}

				if (phases) phases.terraformApply = true;
				console.log('✓ Infrastructure deployed (recovered from state drift)');
				return retryResult;
			} else {
				console.log('✗ Automatic recovery failed - manual import required');
				if (phases) phases.terraformApply = false;
				return {
					...applyResult,
					error: `${applyResult.error}\n\nAutomatic recovery failed. Manual fix:\ncd "${terraformDir}"\nterraform import ${importResult.suggestion || '<resource>'}`,
				};
			}
		}

		if (phases) phases.terraformApply = false;
		return applyResult;
	}

	if (phases) phases.terraformApply = true;
	console.log('✓ Infrastructure deployed');
	return applyResult;
}


/**
 * Attempt to automatically import a resource that already exists
 * Parses Terraform error output to determine resource type and ID, then imports it
 *
 * @param terraformDir - Terraform working directory
 * @param errorOutput - Terraform error output containing "already exists"
 * @returns Import result with success status and suggestion
 */
async function attemptAutoImport(
	terraformDir: string,
	errorOutput: string,
): Promise<{ success: boolean; suggestion?: string }> {
	// Parse error message to extract resource info
	// Example: "CT 200 already exists on node 'node2'"
	// Example: "with proxmox_lxc.homebridge"

	const resourceMatch = errorOutput.match(/with\s+([\w_]+\.\w+)/);
	if (!resourceMatch) {
		return { success: false, suggestion: '<resource> <id>' };
	}

	const resourceName = resourceMatch[1]; // e.g., "proxmox_lxc.homebridge"

	// Try to extract resource ID from error message
	let resourceId: string | null = null;

	// LXC container: "CT 200 already exists on node 'node2'" -> "node2/lxc/200"
	const lxcMatch = errorOutput.match(/CT (\d+) already exists on node '(\w+)'/);
	if (lxcMatch) {
		const vmid = lxcMatch[1];
		const node = lxcMatch[2];
		resourceId = `${node}/lxc/${vmid}`;
	}

	// VM: "VM 100 already exists" -> need to determine format
	// Add more patterns as needed for other resource types

	if (!resourceId) {
		return {
			success: false,
			suggestion: `${resourceName} <id>`,
		};
	}

	// Attempt the import
	console.log(`  Importing ${resourceName} as ${resourceId}...`);

	const result = await executeBuildWithProgress({
		command: 'terraform',
		args: ['import', resourceName, resourceId],
		cwd: terraformDir,
		title: 'Importing existing resource',
		env: {
			TF_IN_AUTOMATION: '1',
		},
	});

	return {
		success: result.success,
		suggestion: `${resourceName} ${resourceId}`,
	};
}

/**
 * Execute a single Terraform command with streaming output
 * Execution function - runs terraform command with fuel-gauge progress
 *
 * @param command - Terraform subcommand (init, apply, etc.)
 * @param args - Additional arguments
 * @param cwd - Working directory
 * @param title - Progress indicator title
 * @returns Execution result
 */
async function executeTerraformCommand(
	command: string,
	args: string[],
	cwd: string,
	title: string,
): Promise<TerraformResult> {
	// Execute with streaming progress
	const result = await executeBuildWithProgress({
		command: 'terraform',
		args: [command, ...args],
		cwd,
		title,
		env: {
			TF_IN_AUTOMATION: '1', // Disable interactive prompts
		},
	});

	return {
		success: result.success,
		output: result.output,
		error: result.error,
		exitCode: result.exitCode,
	};
}
