/**
 * Ansible Execution Service
 *
 * Executes Ansible playbooks with vault password and streaming progress
 */

import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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
export async function executeAnsible(
  generatedPath: string,
  options?: { noInteractive?: boolean },
): Promise<AnsibleResult> {
  const ansibleDir = join(generatedPath, 'ansible');
  const inventoryPath = join(ansibleDir, 'inventory', 'hosts.ini');
  const playbookPath = join(ansibleDir, 'playbook.yml');

  // Get Ansible Vault password
  const vaultPassword = await getVaultPassword();

  // Write vault password to temp file (same approach as ansible/secrets.ts)
  // Using /dev/stdin doesn't work reliably — Ansible tries to execute it as a
  // script and hits permission errors on some platforms.
  const tempDir = await mkdtemp(join(tmpdir(), 'conductor-vault-'));
  const passwordPath = join(tempDir, 'vault-pass');
  await writeFile(passwordPath, vaultPassword, { mode: 0o600 });

  const logPath = join(generatedPath, 'deploy.log');
  log.info('Deploying software...');

  try {
    // Execute ansible-playbook with streaming progress
    // Note: Paths escaped for shell execution (macOS paths contain spaces)
    const result = await executeBuildWithProgress({
      command: 'ansible-playbook',
      args: [
        '-i',
        shellEscape(inventoryPath),
        '--vault-password-file',
        shellEscape(passwordPath),
        shellEscape(playbookPath),
      ],
      cwd: ansibleDir,
      title: 'Deploying software',
      noInteractive: options?.noInteractive,
    });

    // Persist full output to log file for debugging
    const timestamp = new Date().toISOString();
    const logHeader = `\n--- Ansible deploy ${timestamp} ---\n`;
    await appendFile(logPath, logHeader + result.output, 'utf-8');

    if (!result.success) {
      log.warn(`Full deploy log: ${logPath}`);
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
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
