/**
 * iptables Firewall Validation Hook
 *
 * Verifies SSH access to the firewall machine and checks iptables is available.
 */

import { execSync } from 'node:child_process';
import type { HookContext } from '../../../backend/src/hooks/types';

export default async function validateConfig(
  context: HookContext,
): Promise<Record<string, unknown>> {
  const config = context.config as { firewall_ip: string; nat_ip: string };
  const { logger } = context;

  logger.info(`Testing SSH access to firewall at ${config.firewall_ip}...`);

  try {
    const result = execSync(
      `ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 root@${config.firewall_ip} "hostname && iptables --version"`,
      { encoding: 'utf-8', timeout: 10000 },
    ).trim();

    const lines = result.split('\n');
    logger.success(`Connected to: ${lines[0]}`);
    logger.info(`iptables: ${lines[1] || 'available'}`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot SSH to firewall at ${config.firewall_ip}: ${msg}`);
  }

  logger.info(`NAT IP: ${config.nat_ip}`);

  return {};
}
