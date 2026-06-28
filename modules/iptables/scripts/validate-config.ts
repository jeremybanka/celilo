/**
 * iptables Firewall Validation Hook
 *
 * Validates SSH access. Zone selection and per-zone IPs are handled by
 * the deploy interview system.
 */

import { defineHook, execRunner } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';
import { FIREWALL_SSH_OPTS } from './firewall-functions';

export interface ValidateConfigDeps {
  run: Runner;
  config: IptablesConfig;
  logger: HookLogger;
}

export function parseZones(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map(String);
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((z) => z.trim())
      .filter(Boolean);
  }
  return [];
}

export async function iptablesValidateConfig(deps: ValidateConfigDeps): Promise<void> {
  const { run, config, logger } = deps;

  const firewallIp = config.firewall_ip;
  const natIp = config.nat_ip;
  const zones = parseZones(config.zones);

  if (zones.length === 0) {
    throw new Error('No zones configured.');
  }

  logger.info(`Zones: ${zones.join(', ')}`);
  logger.info(`NAT IP: ${natIp}`);

  logger.info(`Testing SSH to ${firewallIp}...`);
  const result = run(
    `ssh ${FIREWALL_SSH_OPTS} root@${firewallIp} "hostname && iptables --version"`,
    { timeoutMs: 10_000 },
  );

  if (!result.ok) {
    throw new Error(`Cannot SSH to firewall at ${firewallIp}: ${result.stderr || result.stdout}`);
  }

  const lines = result.stdout.split('\n');
  logger.success(`Connected to: ${lines[0]}`);
  logger.info(`iptables: ${lines[1] || 'available'}`);
}

export default defineHook<IptablesConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, logger }) =>
    iptablesValidateConfig({ run: execRunner, config, logger }),
});
