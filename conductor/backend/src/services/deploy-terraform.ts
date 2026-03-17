/**
 * Terraform Execution Service
 *
 * Executes Terraform workflow with safety validation and streaming progress
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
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

	// 1. Run terraform init if needed
	if (!existsSync(join(terraformDir, '.terraform'))) {
		console.log('Initializing Terraform...');
		const initResult = await executeTerraformCommand('init', [], terraformDir);
		if (!initResult.success) {
			if (phases) phases.terraformInit = false;
			return initResult;
		}
		console.log('✓ Terraform initialized');
	}

	if (phases) phases.terraformInit = true;

	// 2. Run terraform plan (non-streaming for safety validation)
	console.log('Planning infrastructure changes...');
	const planOutput = await executeTerraformPlanCapture(terraformDir);

	if (!planOutput.success) {
		// Display the actual terraform output so user can debug
		console.error('\nTerraform plan failed:\n');
		console.error(planOutput.output);

		if (phases) phases.terraformPlan = false;
		return {
			success: false,
			output: planOutput.output,
			error: `Terraform plan failed (exit code ${planOutput.exitCode})`,
			exitCode: planOutput.exitCode,
		};
	}

	if (phases) phases.terraformPlan = true;

	// Check exit code: 0 = no changes, 2 = changes present
	if (planOutput.exitCode === 0) {
		console.log('✓ No infrastructure changes needed');
		if (phases) phases.terraformApply = true;
		return { success: true, output: planOutput.output, exitCode: 0 };
	}

	// Exit code 2 = changes present, validate safety
	const safetyCheck = validateTerraformPlanSafety(planOutput.output);
	if (!safetyCheck.safe) {
		if (phases) phases.terraformApply = false;
		return {
			success: false,
			output: planOutput.output,
			error: safetyCheck.error,
			exitCode: 2,
		};
	}

	console.log('✓ Plan validated (safe to apply)');
	console.log('Applying infrastructure changes...');

	// 3. Run terraform apply with streaming progress
	const applyResult = await executeTerraformCommand('apply', ['-auto-approve'], terraformDir);

	if (!applyResult.success) {
		if (phases) phases.terraformApply = false;
		return applyResult;
	}

	if (phases) phases.terraformApply = true;
	console.log('✓ Infrastructure deployed');
	return applyResult;
}

/**
 * Execute Terraform plan and capture output (non-streaming)
 * Execution function - runs terraform plan for validation
 *
 * @param cwd - Working directory (terraform directory)
 * @returns Plan result with captured output
 */
async function executeTerraformPlanCapture(cwd: string): Promise<TerraformResult> {
	return new Promise((resolve) => {
		const outputLines: string[] = [];
		const errorLines: string[] = [];

		// Run terraform plan with detailed exit code and no color
		const child = spawn('terraform', ['plan', '-detailed-exitcode', '-no-color'], {
			cwd,
			env: process.env,
			stdio: ['ignore', 'pipe', 'pipe'],
		});

		child.stdout.on('data', (data) => {
			outputLines.push(data.toString());
		});

		child.stderr.on('data', (data) => {
			errorLines.push(data.toString());
		});

		child.on('close', (exitCode) => {
			const output = outputLines.join('');
			const errorOutput = errorLines.join('');
			const fullOutput = output + errorOutput;

			// Exit codes: 0 = no changes, 1 = error, 2 = changes present
			if (exitCode === 0 || exitCode === 2) {
				resolve({
					success: true,
					output: fullOutput,
					exitCode: exitCode || 0,
				});
			} else {
				resolve({
					success: false,
					output: fullOutput,
					error: `Terraform plan exited with code ${exitCode}`,
					exitCode: exitCode || 1,
				});
			}
		});

		child.on('error', (error) => {
			resolve({
				success: false,
				output: outputLines.join(''),
				error: error.message,
				exitCode: 1,
			});
		});
	});
}

/**
 * Execute a single Terraform command with streaming output
 * Execution function - runs terraform command with fuel-gauge progress
 *
 * @param command - Terraform subcommand (init, apply, etc.)
 * @param args - Additional arguments
 * @param cwd - Working directory
 * @returns Execution result
 */
async function executeTerraformCommand(
	command: string,
	args: string[],
	cwd: string,
): Promise<TerraformResult> {
	// Execute with streaming progress
	const result = await executeBuildWithProgress({
		command: 'terraform',
		args: [command, ...args],
		cwd,
	});

	return {
		success: result.success,
		output: result.output,
		error: result.error,
		exitCode: result.exitCode,
	};
}
