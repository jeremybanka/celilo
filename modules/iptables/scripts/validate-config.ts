/**
 * iptables Firewall Validation Hook
 *
 * Validates SSH access. Zone selection and per-zone IPs are handled by
 * the deploy interview system.
 */

import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import type { IptablesConfig } from '../celilo/types';
import { parseUpstreamAccessRules } from './upstream-access';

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
  parseUpstreamAccessRules(config.upstream_access_rules);

  if (zones.length === 0) {
    throw new Error('No zones configured.');
  }

  logger.info(`Zones: ${zones.join(', ')}`);
  logger.info(`NAT IP: ${natIp}`);

  logger.info(`Testing SSH to ${firewallIp}...`);
  // The firewall is a machine addressed by config, not a deployed system.
  // 30s (not the 10s default): under e2e builder load the SSH handshake can
  // exceed 10s and surface as `spawnSync ETIMEDOUT`, failing validate_config on
  // an otherwise-reachable firewall.
  const result = probe(
    { ipv4_address: firewallIp },
    { kind: 'command', command: 'hostname && iptables --version' },
    run,
    { timeoutMs: 30_000 },
  );

  if (!result.healthy) {
    throw new Error(`Cannot SSH to firewall at ${firewallIp}: ${result.detail}`);
  }

  const lines = result.detail.split('\n');
  logger.success(`Connected to: ${lines[0]}`);
  logger.info(`iptables: ${lines[1] || 'available'}`);
}

export default defineHook<IptablesConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, logger }) =>
    iptablesValidateConfig({ run: execRunner, config, logger }),
});
