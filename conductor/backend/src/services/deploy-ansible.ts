/**
 * Ansible Execution Service
 *
 * Executes Ansible playbooks with vault password and streaming progress
 */

import { join } from 'node:path';
import { deriveVaultPassword } from '../secrets/vault';
import { executeBuildWithProgress } from './build-stream';

export interface AnsibleResult {
	success: boolean;
	output: string;
	error?: string;
}

/**
 * Execute Ansible playbook with streaming progress
 * Execution function - performs software deployment
 *
 * @param generatedPath - Path to generated plugin artifacts
 * @returns Ansible execution result
 */
export async function executeAnsible(generatedPath: string): Promise<AnsibleResult> {
	const ansibleDir = join(generatedPath, 'ansible');
	const inventoryPath = join(ansibleDir, 'inventory', 'hosts.ini');
	const playbookPath = join(ansibleDir, 'playbook.yml');

	// Get Ansible Vault password
	const vaultPassword = deriveVaultPassword();

	console.log('Deploying software...');

	// Execute ansible-playbook with streaming progress
	const result = await executeBuildWithProgress({
		command: 'ansible-playbook',
		args: ['-i', inventoryPath, '--vault-password-file', '/dev/stdin', playbookPath],
		cwd: ansibleDir,
		stdin: vaultPassword,
	});

	if (!result.success) {
		return {
			success: false,
			output: result.output,
			error: result.error || 'Ansible deployment failed',
		};
	}

	console.log('✓ Software deployed');
	return {
		success: true,
		output: result.output,
	};
}
