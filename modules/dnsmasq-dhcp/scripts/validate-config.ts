import { defineHook, execRunner, probe } from '@celilo/capabilities';
import type { HookLogger, Runner } from '@celilo/capabilities';
import type { DnsmasqDhcpConfig } from '../celilo/types';
import { validateDhcpConfig } from './dhcp-config';

export async function validateConfig(
  config: DnsmasqDhcpConfig,
  logger: HookLogger,
  run: Runner,
): Promise<void> {
  validateDhcpConfig(config);
  const result = probe(
    { ipv4_address: config.server_ip },
    { kind: 'command', command: `hostname && ip link show ${config.interface}` },
    run,
    { timeoutMs: 30_000 },
  );
  if (!result.healthy)
    throw new Error(`Cannot validate DHCP host ${config.server_ip}: ${result.detail}`);
  logger.success(`DHCP host reachable; ${config.interface} exists`);
}

export default defineHook<DnsmasqDhcpConfig, [], [], 'validate_config'>({
  hook: 'validate_config',
  requires: [],
  handler: async ({ config, logger }) => validateConfig(config, logger, execRunner),
});
