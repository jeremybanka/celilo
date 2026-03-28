/**
 * Ansible Execution Service
 *
 * Executes Ansible playbooks with vault password and streaming progress
 */

import { join } from 'node:path';
import { log } from '../cli/prompts';
import { getVaultPassword } from '../secrets/vault';
import { shellEscape } from '../utils/shell';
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
 * @param generatedPath - Path to generated module artifacts
 * @returns Ansible execution result
 */
export async function executeAnsible(generatedPath: string): Promise<AnsibleResult> {
  const ansibleDir = join(generatedPath, 'ansible');
  const inventoryPath = join(ansibleDir, 'inventory', 'hosts.ini');
  const playbookPath = join(ansibleDir, 'playbook.yml');

  // Get Ansible Vault password
  const vaultPassword = await getVaultPassword();

  log.info('Deploying software...');

  // Execute ansible-playbook with streaming progress
  // Note: Paths escaped for shell execution (macOS paths contain spaces)
  const result = await executeBuildWithProgress({
    command: 'ansible-playbook',
    args: [
      '-i',
      shellEscape(inventoryPath),
      '--vault-password-file',
      '/dev/stdin',
      shellEscape(playbookPath),
    ],
    cwd: ansibleDir,
    stdin: vaultPassword,
    title: 'Deploying software',
  });

  if (!result.success) {
    return {
      success: false,
      output: result.output,
      error: result.error || 'Ansible deployment failed',
    };
  }

  log.success('Software deployed');
  return {
    success: true,
    output: result.output,
  };
}
