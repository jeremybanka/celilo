import { join } from 'node:path';
import { log } from '../cli/prompts';
import { executeBuildWithProgress } from './build-stream';
import { validateTerraformPlanSafety } from './terraform-safety';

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
 * @param serviceCredentials - Optional service credentials to pass as TF_VAR_* environment variables
 * @returns Terraform execution result
 */
export async function executeTerraform(
  generatedPath: string,
  phases?: {
    terraformInit?: boolean;
    terraformPlan?: boolean;
    terraformApply?: boolean;
  },
  serviceCredentials?: Record<string, unknown>,
): Promise<TerraformResult> {
  const terraformDir = join(generatedPath, 'terraform');

  // Build environment variables for Terraform
  // Pass service credentials as TF_VAR_* variables
  const terraformEnv: Record<string, string> = {
    TF_IN_AUTOMATION: '1', // Disable interactive prompts
  };

  if (serviceCredentials) {
    for (const [key, value] of Object.entries(serviceCredentials)) {
      // Convert credential keys to TF_VAR format
      // e.g., api_token -> TF_VAR_digitalocean_token
      // Assumes variable in Terraform is named <provider>_token
      if (key === 'api_token' || key === 'token') {
        // For now, use a simple mapping - could be made more sophisticated
        terraformEnv.TF_VAR_digitalocean_token = String(value);
      }
    }
  }

  // 1. Always run terraform init -upgrade
  // This ensures provider versions are updated when templates change
  // It's idempotent and safe to run on every deployment
  const initResult = await executeTerraformCommand(
    'init',
    ['-upgrade'],
    terraformDir,
    'Initializing Terraform',
    terraformEnv,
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
    env: terraformEnv,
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
    log.message('  No changes needed');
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
  const applyResult = await executeTerraformCommand(
    'apply',
    ['-auto-approve'],
    terraformDir,
    'Applying infrastructure',
    terraformEnv,
  );

  if (!applyResult.success) {
    // Check if failure is due to "already exists" - this happens when Terraform
    // loses connection during creation but the resource was actually created
    if (applyResult.output.includes('already exists')) {
      log.warn('Resource already exists - attempting automatic recovery...');

      // Try to import existing resource into state
      const importResult = await attemptAutoImport(terraformDir, applyResult.output);

      if (importResult.success) {
        log.success('Resource imported into Terraform state');
        log.message('  Retrying deployment...');

        // Retry apply after successful import
        const retryResult = await executeTerraformCommand(
          'apply',
          ['-auto-approve'],
          terraformDir,
          'Applying infrastructure',
          terraformEnv,
        );

        if (!retryResult.success) {
          if (phases) phases.terraformApply = false;
          return retryResult;
        }

        if (phases) phases.terraformApply = true;
        log.success('Infrastructure deployed (recovered from state drift)');
        return retryResult;
      }
      log.error('Automatic recovery failed - manual import required');
      if (phases) phases.terraformApply = false;
      return {
        ...applyResult,
        error: `${applyResult.error}\n\nAutomatic recovery failed. Manual fix:\ncd "${terraformDir}"\nterraform import ${importResult.suggestion || '<resource>'}`,
      };
    }

    if (phases) phases.terraformApply = false;
    return applyResult;
  }

  if (phases) phases.terraformApply = true;
  log.success('Infrastructure deployed');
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
  log.info(`  Importing ${resourceName} as ${resourceId}...`);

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
 * @param env - Environment variables
 * @returns Execution result
 */
async function executeTerraformCommand(
  command: string,
  args: string[],
  cwd: string,
  title: string,
  env: Record<string, string>,
): Promise<TerraformResult> {
  // Execute with streaming progress
  const result = await executeBuildWithProgress({
    command: 'terraform',
    args: [command, ...args],
    cwd,
    title,
    env,
  });

  return {
    success: result.success,
    output: result.output,
    error: result.error,
    exitCode: result.exitCode,
  };
}

/**
 * Parse Terraform outputs after successful apply
 * Execution function - queries Terraform state for outputs
 *
 * @param terraformDir - Terraform working directory
 * @returns Parsed Terraform outputs or null if none exist
 */
export async function parseTerraformOutputs(
  terraformDir: string,
): Promise<Record<string, unknown> | null> {
  const result = await executeBuildWithProgress({
    command: 'terraform',
    args: ['output', '-json'],
    cwd: terraformDir,
    title: 'Reading Terraform outputs',
    env: { TF_IN_AUTOMATION: '1' },
  });

  if (!result.success) {
    // No outputs defined is not an error - return null
    if (result.output.includes('no outputs')) {
      return null;
    }
    throw new Error(`Failed to read Terraform outputs: ${result.error}`);
  }

  try {
    return JSON.parse(result.output) as Record<string, unknown>;
  } catch (error) {
    throw new Error(
      `Failed to parse Terraform outputs JSON: ${error instanceof Error ? error.message : 'Unknown error'}`,
    );
  }
}
